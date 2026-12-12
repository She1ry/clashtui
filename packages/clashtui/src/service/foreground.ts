/** Foreground supervisor for Linux environments without a native service manager. */

import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  existsSync,
  lstatSync,
  openSync,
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
  controlSocketPath,
  controlTokenPath,
  instancePaths,
  readInstance,
  resolveRuntimeDir,
} from '../config/instance.js';
import { acquireSingletonLock } from '../config/publish-lock.js';
import { IpcClient } from '../ipc/client.js';

export const FOREGROUND_OWNER_FILE = 'foreground-owner.json';
export const FOREGROUND_LOCK_FILE = 'foreground.lock';
export const DEFAULT_FOREGROUND_RESTART_MS = 1_000;
export const DEFAULT_FOREGROUND_STOP_TIMEOUT_MS = 5_000;
export const DEFAULT_FOREGROUND_READY_TIMEOUT_MS = 20_000;
export const DEFAULT_FOREGROUND_READY_POLL_MS = 100;
const DEFAULT_FOREGROUND_COMPETITOR_WAIT_MS = 2_000;
export const FOREGROUND_STARTUP_LOG = 'startup.log';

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

export interface EnsureForegroundServiceOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cliEntry?: string;
  readonly spawn?: typeof spawn;
  readonly timeoutMs?: number;
  readonly pollMs?: number;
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

function managedCorePids(instanceRoot: string): number[] | null {
  const pids: number[] = [];
  try {
    for (const entry of readdirSync('/proc')) {
      if (!/^[0-9]+$/.test(entry)) continue;
      const pid = Number(entry);
      if (pid > 0 && runsManagedCore(instanceRoot, pid)) pids.push(pid);
    }
  } catch {
    return null;
  }
  return pids;
}

function managerEntryPath(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '../daemon/main.js');
}

function openPrivateStartupLog(path: string): number {
  let fd: number;
  try {
    fd = openSync(
      path,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_APPEND | fsConstants.O_NOFOLLOW,
      0o600,
    );
  } catch (error) {
    throw new ForegroundLauncherError(
      'ownership_failed',
      `cannot safely open the private service log ${path}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  try {
    const info = fstatSync(fd);
    const uid = process.getuid?.();
    if (
      !info.isFile() ||
      (info.mode & 0o077) !== 0 ||
      (uid !== undefined && info.uid !== uid)
    ) {
      throw new ForegroundLauncherError(
        'owner_file_unsafe',
        `service log ${path} must be a regular private file owned by the current user`,
      );
    }
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

async function foregroundServiceReady(
  instanceRoot: string,
  env: NodeJS.ProcessEnv,
): Promise<ForegroundServiceStatus | null> {
  const owner = foregroundServiceStatus(instanceRoot);
  if (!owner.running || owner.managerPid === null || owner.corePid === null) return null;
  try {
    const instance = readInstance(instancePaths(instanceRoot).instanceFile);
    if (instance === undefined) return null;
    const runtime = resolveRuntimeDir({ root: instanceRoot, instanceId: instance.instanceId, env });
    const tokenPath = controlTokenPath(runtime.dir);
    const info = lstatSync(tokenPath);
    const uid = process.getuid?.();
    if (
      info.isSymbolicLink() ||
      !info.isFile() ||
      (info.mode & 0o077) !== 0 ||
      (uid !== undefined && info.uid !== uid)
    ) return null;
    const token = readFileSync(tokenPath, 'utf8').trim();
    if (token === '') return null;
    const client = new IpcClient({
      socketPath: controlSocketPath(runtime.dir),
      token,
      timeoutMs: 1_000,
    });
    const status = await client.status<{
      readonly daemon?: { readonly pid?: unknown };
      readonly core?: { readonly state?: unknown };
    }>();
    if (status.daemon?.pid !== owner.managerPid || status.core?.state !== 'running') return null;
    return owner;
  } catch {
    return null;
  }
}

async function foregroundLockHeld(instanceRoot: string): Promise<boolean> {
  const paths = instancePaths(instanceRoot);
  try {
    const lock = await acquireAdvisoryLock(join(paths.locksDir, FOREGROUND_LOCK_FILE), {
      timeoutMs: 0,
      errorPrefix: 'foreground launcher lock probe',
    });
    lock.release();
    return false;
  } catch (error) {
    return error instanceof LockError && /timed out waiting/.test(messageOf(error));
  }
}

/**
 * Start an external manager/core pair detached when needed, then wait until the
 * authenticated manager reports its managed Mihomo process running. The log is
 * private and kept under the instance so failed first starts have a diagnosis.
 */
export async function ensureForegroundService(
  instanceRootInput: string,
  options: EnsureForegroundServiceOptions = {},
): Promise<ForegroundServiceStatus> {
  const instanceRoot = resolve(instanceRootInput);
  const instance = readInstance(instancePaths(instanceRoot).instanceFile);
  if (instance === undefined) {
    throw new ForegroundLauncherError('instance_missing', `no managed instance at ${instanceRoot}; run setup first`);
  }
  if (instance.backend !== 'external') {
    throw new ForegroundLauncherError('unsupported_platform', `automatic detached startup is only used by external instances (${instanceRoot})`);
  }
  if (process.platform !== 'linux') {
    throw new ForegroundLauncherError('unsupported_platform', 'the foreground service launcher requires Linux');
  }
  assertRuntimePointer(instanceRoot);
  const paths = instancePaths(instanceRoot);
  const coreProgram = join(paths.binCurrent, 'mihomo');
  if (!existsSync(coreProgram)) {
    throw new ForegroundLauncherError('core_missing', `the managed core is unavailable at ${coreProgram}; rerun setup to install it`);
  }
  const cliEntry = options.cliEntry ?? process.argv[1];
  if (typeof cliEntry !== 'string' || cliEntry === '' || !existsSync(resolve(cliEntry))) {
    throw new ForegroundLauncherError('child_start_failed', 'cannot find the installed ClashTui CLI entry to start the external services');
  }

  const env = { ...(options.env ?? process.env) };
  const timeoutMs = Math.max(1_000, options.timeoutMs ?? DEFAULT_FOREGROUND_READY_TIMEOUT_MS);
  const pollMs = Math.max(20, options.pollMs ?? DEFAULT_FOREGROUND_READY_POLL_MS);
  const spawnProcess = options.spawn ?? spawn;
  const logPath = join(paths.runDir, FOREGROUND_STARTUP_LOG);
  let launchAttempted = false;
  let launcherPid: number | null = null;
  const childExit: { value: { readonly code: number | null; readonly signal: NodeJS.Signals | null; readonly error: Error | null } | null } = { value: null };
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await foregroundServiceReady(instanceRoot, env);
    if (ready !== null) return ready;

    const owner = foregroundServiceStatus(instanceRoot);
    if (!owner.running && !launchAttempted) {
      ensurePrivateDir(paths.runDir);
      const logFd = openPrivateStartupLog(logPath);
      try {
        const child = spawnProcess(process.execPath, [resolve(cliEntry), `--instance=${instanceRoot}`, 'service', 'run'], {
          cwd: instanceRoot,
          env: { ...env, CLASHTUI_INSTANCE: instanceRoot },
          detached: true,
          stdio: ['ignore', logFd, logFd],
        });
        launcherPid = child.pid ?? null;
        child.once('error', (error) => {
          childExit.value = { code: null, signal: null, error };
        });
        child.once('exit', (code, signal) => {
          childExit.value = { code, signal, error: null };
        });
        child.unref();
      } catch (error) {
        throw new ForegroundLauncherError(
          'child_start_failed',
          `cannot start the detached service launcher; private log: ${logPath}: ${messageOf(error)}`,
          { cause: error },
        );
      } finally {
        closeSync(logFd);
      }
      launchAttempted = true;
    }

    if (childExit.value !== null && (launcherPid === null || !pidIsAlive(launcherPid))) {
      // Another interactive invocation may have been spawned at the same time
      // and still be acquiring foreground.lock. In particular, the losing
      // launcher can exit before the winner's lock becomes visible on a slower
      // host, so poll for a bounded window instead of treating that gap as a
      // failed service start.
      const competitorDeadline = Math.min(
        deadline,
        Date.now() + DEFAULT_FOREGROUND_COMPETITOR_WAIT_MS,
      );
      let competingOwner = false;
      while (Date.now() < competitorDeadline) {
        if (foregroundServiceStatus(instanceRoot).running || await foregroundLockHeld(instanceRoot)) {
          competingOwner = true;
          break;
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, pollMs));
      }
      if (competingOwner) {
        // Its manager may still be starting or has not written its owner
        // record yet; continue the authenticated readiness check.
        continue;
      }
      // Let the CLI flush its actionable error into the private log first.
      await new Promise((resolveWait) => setTimeout(resolveWait, Math.min(150, pollMs)));
      const exitDetail = childExit.value.error !== null
        ? ` (${messageOf(childExit.value.error)})`
        : ` (exit ${String(childExit.value.code)}, signal ${String(childExit.value.signal)})`;
      throw new ForegroundLauncherError(
        'child_start_failed',
        `the detached service launcher exited before manager and Mihomo were ready${exitDetail}; inspect the private log at ${logPath}`,
      );
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, pollMs));
  }

  throw new ForegroundLauncherError(
    'child_start_failed',
    `manager and Mihomo for ${instanceRoot} did not become ready within ${String(timeoutMs)} ms; inspect the private log at ${logPath}${launchAttempted ? '' : ' (an existing foreground launcher is still starting)'}`,
  );
}

function isManagedManager(instanceRoot: string, pid: number): boolean {
  const args = processArguments(pid);
  return args.includes(managerEntryPath()) && args.includes(`--instance=${instanceRoot}`);
}

async function managerPidFromControlSocket(
  instanceRoot: string,
  instanceId: string,
  env: NodeJS.ProcessEnv,
): Promise<number | null> {
  try {
    const runtime = resolveRuntimeDir({ root: instanceRoot, instanceId, env });
    const tokenPath = controlTokenPath(runtime.dir);
    const info = lstatSync(tokenPath);
    const uid = process.getuid?.();
    if (
      info.isSymbolicLink() ||
      !info.isFile() ||
      (info.mode & 0o077) !== 0 ||
      (uid !== undefined && info.uid !== uid)
    ) return null;
    const token = readFileSync(tokenPath, 'utf8').trim();
    if (token === '') return null;
    const client = new IpcClient({
      socketPath: controlSocketPath(runtime.dir),
      token,
      timeoutMs: 1_000,
    });
    const status = await client.status<{ daemon?: { pid?: unknown } }>();
    const pid = status.daemon?.pid;
    return typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

async function acquireDaemonLockOrRecoverOrphan(
  instanceRoot: string,
  instanceId: string,
  paths: ReturnType<typeof instancePaths>,
  env: NodeJS.ProcessEnv,
): Promise<Awaited<ReturnType<typeof acquireSingletonLock>>> {
  const acquire = (): ReturnType<typeof acquireSingletonLock> =>
    acquireSingletonLock(paths.locksDir, { timeoutMs: 0 });
  const acquireWhenNoCore = async (): Promise<Awaited<ReturnType<typeof acquireSingletonLock>>> => {
    const lock = await acquire();
    const corePids = managedCorePids(instanceRoot);
    if (corePids === null) {
      lock.release();
      throw new ForegroundLauncherError(
        'ownership_failed',
        `cannot inspect Linux process arguments to confirm whether Mihomo for ${instanceRoot} is already running; no process was started`,
      );
    }
    if (corePids.length > 0) {
      lock.release();
      throw new ForegroundLauncherError(
        'already_running',
        `managed Mihomo pid${corePids.length === 1 ? '' : 's'} ${corePids.join(', ')} already run outside a foreground launcher for ${instanceRoot}; no process was started or signalled. Stop the owning entry before retrying service run`,
      );
    }
    return lock;
  };
  try {
    return await acquireWhenNoCore();
  } catch (error) {
    if (error instanceof ForegroundLauncherError) throw error;
    if (!(error instanceof LockError) || !/timed out waiting/.test(messageOf(error))) throw error;
  }

  // This caller already owns foreground.lock, so no active external launcher
  // can own the manager. Only recover a manager authenticated on this exact
  // instance socket and verified against its actual /proc command line.
  const recoveryDeadline = Date.now() + 2_000;
  let managerPid: number | null = null;
  while (Date.now() < recoveryDeadline) {
    managerPid = await managerPidFromControlSocket(instanceRoot, instanceId, env);
    if (managerPid !== null) break;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  if (managerPid === null || !isManagedManager(instanceRoot, managerPid)) {
    throw new ForegroundLauncherError(
      'already_running',
      `the daemon lock for ${instanceRoot} is held, but its manager could not be verified through the authenticated control socket and process arguments; no process was signalled. Check the manager process and runtime socket, then retry service run`,
    );
  }

  const corePids = managedCorePids(instanceRoot);
  if (corePids === null) {
    throw new ForegroundLauncherError(
      'ownership_failed',
      `cannot inspect Linux process arguments to confirm whether Mihomo for ${instanceRoot} is already running; no process was signalled`,
    );
  }
  if (corePids.length > 0) {
    throw new ForegroundLauncherError(
      'already_running',
      `manager pid ${String(managerPid)} is orphaned, but managed Mihomo pid${corePids.length === 1 ? '' : 's'} ${corePids.join(', ')} still run outside a foreground launcher; no process was signalled. Stop the owning entry before retrying service run`,
    );
  }

  // The authenticated socket supplied this PID, and /proc confirmed both the
  // shipped daemon entry point and exact instance argument. SIGTERM follows
  // the daemon's normal asynchronous shutdown path; no lock or socket is unlinked.
  try {
    process.kill(managerPid, 'SIGTERM');
  } catch (error) {
    throw new ForegroundLauncherError(
      'ownership_failed',
      `cannot gracefully stop verified orphan manager pid ${String(managerPid)} for ${instanceRoot}: ${messageOf(error)}`,
      { cause: error },
    );
  }

  const releaseDeadline = Date.now() + 5_000;
  let lastError: unknown;
  while (Date.now() < releaseDeadline) {
    try {
      return await acquireWhenNoCore();
    } catch (error) {
      if (error instanceof ForegroundLauncherError) throw error;
      lastError = error;
      if (!(error instanceof LockError) || !/timed out waiting/.test(messageOf(error))) {
        throw error;
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
  }
  throw new ForegroundLauncherError(
    'already_running',
    `verified orphan manager pid ${String(managerPid)} did not release the daemon lock for ${instanceRoot} after SIGTERM; no lock file was removed`,
    { cause: lastError instanceof Error ? lastError : undefined },
  );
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

  const daemonLock = await acquireDaemonLockOrRecoverOrphan(
    instanceRoot,
    instance.instanceId,
    paths,
    env,
  ).catch((error: unknown) => {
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

  const managerEntry = options.managerEntry ?? managerEntryPath();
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
