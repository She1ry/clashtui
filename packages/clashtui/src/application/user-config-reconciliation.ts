/**
 * Digest-based reconciliation for the user's YAML source. The sidecar records
 * what was observed and last applied; it never replaces instance runtime
 * state or publishes a candidate itself.
 */

import { createHash } from 'node:crypto';
import {
  lstatSync,
  readFileSync,
  watch,
} from 'node:fs';
import type { FSWatcher, Stats } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { writeAtomicDetailed } from '../config/atomic.js';
import { PRIVATE_FILE_MODE } from '../config/instance.js';
import {
  expectInteger,
  expectObject,
  expectString,
  expectTimestamp,
} from '../config/json.js';
import {
  assertPrivateUserConfigDir,
  assertPrivateUserConfigFile,
  parseUserConfig,
  parseUserConfigText,
  redactConfigDiagnostic,
  resolveUserConfigPath,
  writeUserConfigFile,
  type UserConfig,
  type UserConfigFileOptions,
  type UserConfigWriteResult,
} from '../config/user-config.js';

export const USER_CONFIG_RECONCILIATION_FILE = 'user-config-reconciliation.json';
export const DEFAULT_USER_CONFIG_POLL_MS = 30_000;
export const DEFAULT_USER_CONFIG_DEBOUNCE_MS = 150;

export interface UserConfigReconciliationErrorRecord {
  readonly code: 'invalid_config' | 'apply_failed' | 'read_failed';
  readonly message: string;
}

export interface UserConfigReconciliationRecord {
  readonly schemaVersion: 1;
  /** Digest of the last file content observed, including invalid input. */
  readonly observedDigest: string | null;
  /** Digest last successfully reconciled into runtime state. */
  readonly reconciledDigest: string | null;
  readonly error: UserConfigReconciliationErrorRecord | null;
  readonly updatedAt: string;
}

export type UserConfigReconciliationResult =
  | {
      readonly state: 'reconciled' | 'unchanged';
      readonly digest: string;
      readonly config: UserConfig;
      readonly record: UserConfigReconciliationRecord;
    }
  | {
      readonly state: 'invalid' | 'failed';
      readonly digest: string | null;
      readonly error: UserConfigReconciliationErrorRecord;
      readonly record: UserConfigReconciliationRecord;
    };

export class UserConfigRevisionConflict extends Error {
  readonly code = 'revision_conflict';

  constructor(expectedDigest: string, currentDigest: string) {
    super(
      `user configuration changed while it was being edited (expected ${expectedDigest}, found ${currentDigest}); reload the latest values before saving`,
    );
    this.name = 'UserConfigRevisionConflict';
  }
}

export class UserConfigReconciliationError extends Error {
  constructor(message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = 'UserConfigReconciliationError';
  }
}

export interface UserConfigReconcilerOptions {
  readonly userConfigPath?: string;
  readonly pollMs?: number;
  readonly debounceMs?: number;
  readonly uid?: number;
  readonly io?: UserConfigFileOptions['io'];
  readonly now?: () => Date;
  readonly apply: (config: UserConfig, digest: string) => Promise<void> | void;
  readonly onStatus?: (result: UserConfigReconciliationResult) => void;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function uidOf(options: { readonly uid?: number }): number | undefined {
  return options.uid ?? (process.getuid === undefined ? undefined : process.getuid());
}

function uidOptions(uid: number | undefined): { readonly uid?: number } {
  return uid === undefined ? {} : { uid };
}

function configFileOptions(
  uid: number | undefined,
  io: UserConfigFileOptions['io'],
): UserConfigFileOptions {
  return {
    ...uidOptions(uid),
    ...(io === undefined ? {} : { io }),
  };
}

function defaultRecord(now: Date): UserConfigReconciliationRecord {
  return {
    schemaVersion: 1,
    observedDigest: null,
    reconciledDigest: null,
    error: null,
    updatedAt: now.toISOString(),
  };
}

function parseError(value: unknown, where: string): UserConfigReconciliationErrorRecord | null {
  if (value === null) return null;
  const record = expectObject(value, where, ['code', 'message']);
  const code = record['code'];
  if (code !== 'invalid_config' && code !== 'apply_failed' && code !== 'read_failed') {
    throw new UserConfigReconciliationError(`${where}.code: unsupported error code`);
  }
  return {
    code,
    message: expectString(record['message'], `${where}.message`, { minLength: 1, maxLength: 4096 }),
  };
}

export function parseUserConfigReconciliationRecord(
  value: unknown,
  where = USER_CONFIG_RECONCILIATION_FILE,
): UserConfigReconciliationRecord {
  const record = expectObject(value, where, [
    'schemaVersion',
    'observedDigest',
    'reconciledDigest',
    'error',
    'updatedAt',
  ]);
  if (expectInteger(record['schemaVersion'], `${where}.schemaVersion`) !== 1) {
    throw new UserConfigReconciliationError(`${where}: unsupported schema version`);
  }
  const digestValue = (value: unknown, name: string): string | null => {
    if (value === null) return null;
    const digest = expectString(value, `${where}.${name}`, {
      pattern: /^[a-f0-9]{64}$/,
      patternHint: 'a lowercase SHA-256 digest',
    });
    return digest;
  };
  return {
    schemaVersion: 1,
    observedDigest: digestValue(record['observedDigest'], 'observedDigest'),
    reconciledDigest: digestValue(record['reconciledDigest'], 'reconciledDigest'),
    error: parseError(record['error'], `${where}.error`),
    updatedAt: expectTimestamp(record['updatedAt'], `${where}.updatedAt`),
  };
}

function parseRecordText(text: string, path: string): UserConfigReconciliationRecord {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new UserConfigReconciliationError(
      `cannot parse reconciliation sidecar ${path}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  return parseUserConfigReconciliationRecord(value, path);
}

function serializeRecord(record: UserConfigReconciliationRecord): string {
  return `${JSON.stringify(parseUserConfigReconciliationRecord(record), null, 2)}\n`;
}

function assertPrivateConfigDirectory(path: string, options: { readonly uid?: number }): Stats {
  return assertPrivateUserConfigDir(path, uidOptions(uidOf(options)));
}

function readPrivateText(path: string, options: { readonly uid?: number }): string {
  assertPrivateConfigDirectory(dirname(path), options);
  assertPrivateUserConfigFile(path, uidOptions(uidOf(options)));
  return readFileSync(path, 'utf8');
}

/** Strict sidecar reader. A missing file means no successful reconciliation yet. */
export function readUserConfigReconciliation(
  instanceRoot: string,
  options: { readonly uid?: number; readonly now?: () => Date } = {},
): UserConfigReconciliationRecord {
  const path = join(instanceRoot, USER_CONFIG_RECONCILIATION_FILE);
  let text: string;
  try {
    text = readPrivateText(path, options);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return defaultRecord(options.now?.() ?? new Date());
    }
    try {
      lstatSync(path);
    } catch (statError) {
      if ((statError as NodeJS.ErrnoException).code === 'ENOENT') {
        return defaultRecord(options.now?.() ?? new Date());
      }
    }
    throw error;
  }
  return parseRecordText(text, path);
}

function writeSidecar(
  instanceRoot: string,
  record: UserConfigReconciliationRecord,
  options: { readonly uid?: number; readonly io?: UserConfigFileOptions['io'] },
): void {
  assertPrivateConfigDirectory(instanceRoot, options);
  const path = join(instanceRoot, USER_CONFIG_RECONCILIATION_FILE);
  let exists = false;
  try {
    lstatSync(path);
    exists = true;
    assertPrivateUserConfigFile(path, uidOptions(uidOf(options)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  writeAtomicDetailed(path, serializeRecord(record), {
    mode: PRIVATE_FILE_MODE,
    noReplace: !exists,
    rejectSymlink: true,
    ...(options.io === undefined ? {} : { io: options.io }),
  });
}

export class UserConfigReconciler {
  readonly instanceRoot: string;
  readonly userConfigPath: string;
  readonly sidecarPath: string;

  private readonly pollMs: number;
  private readonly debounceMs: number;
  private readonly uid: number | undefined;
  private readonly io: UserConfigFileOptions['io'] | undefined;
  private readonly now: () => Date;
  private readonly apply: UserConfigReconcilerOptions['apply'];
  private readonly onStatus: UserConfigReconcilerOptions['onStatus'];
  private watcher: FSWatcher | undefined;
  private pollTimer: NodeJS.Timeout | undefined;
  private debounceTimer: NodeJS.Timeout | undefined;
  private inFlight: Promise<UserConfigReconciliationResult> | undefined;
  private rerunRequested = false;

  constructor(instanceRoot: string, options: UserConfigReconcilerOptions) {
    this.instanceRoot = instanceRoot;
    this.userConfigPath = options.userConfigPath ?? resolveUserConfigPath();
    this.sidecarPath = join(instanceRoot, USER_CONFIG_RECONCILIATION_FILE);
    this.pollMs = Math.max(250, options.pollMs ?? DEFAULT_USER_CONFIG_POLL_MS);
    this.debounceMs = Math.max(0, options.debounceMs ?? DEFAULT_USER_CONFIG_DEBOUNCE_MS);
    this.uid = options.uid;
    this.io = options.io;
    this.now = options.now ?? (() => new Date());
    this.apply = options.apply;
    this.onStatus = options.onStatus;
  }

  /** Watch the YAML parent directory and poll as a fallback for bind mounts. */
  async start(): Promise<UserConfigReconciliationResult> {
    if (this.watcher !== undefined) return this.checkNow();
    assertPrivateConfigDirectory(this.instanceRoot, uidOptions(this.uid));
    try {
      this.watcher = watch(dirname(this.userConfigPath), (_event, filename) => {
        if (filename === null || filename.toString() === basename(this.userConfigPath)) {
          this.scheduleCheck();
        }
      });
      this.watcher.on('error', () => {
        // The poll remains active when a bind mount or filesystem drops events.
      });
    } catch {
      // Directory watches are an optimization. The digest poll remains the
      // correctness fallback for filesystems without usable watch events.
    }
    this.pollTimer = setInterval(() => this.scheduleCheck(), this.pollMs);
    this.pollTimer.unref?.();
    return this.checkNow();
  }

  async stop(): Promise<void> {
    this.watcher?.close();
    this.watcher = undefined;
    if (this.pollTimer !== undefined) clearInterval(this.pollTimer);
    if (this.debounceTimer !== undefined) clearTimeout(this.debounceTimer);
    this.pollTimer = undefined;
    this.debounceTimer = undefined;
    this.rerunRequested = false;
    await this.inFlight;
  }

  /** Current strict sidecar status, including the last successful digest. */
  status(): UserConfigReconciliationRecord {
    return readUserConfigReconciliation(this.instanceRoot, {
      ...uidOptions(this.uid),
      now: this.now,
    });
  }

  /** Coalesce duplicate events and apply each observed digest at most once at a time. */
  checkNow(): Promise<UserConfigReconciliationResult> {
    if (this.inFlight !== undefined) {
      this.rerunRequested = true;
      return this.inFlight;
    }
    const pending = this.reconcileOnce().finally(() => {
      this.inFlight = undefined;
      if (this.rerunRequested) {
        this.rerunRequested = false;
        queueMicrotask(() => void this.checkNow());
      }
    });
    this.inFlight = pending;
    return pending;
  }

  /**
   * Save a TUI/CLI draft only against the YAML digest it was read from. The
   * comparison and atomic replace are synchronous, so daemon requests serialize
   * through the event loop; a stale draft never replaces an already-observed
   * external edit.
   */
  async saveFromClient(
    expectedDigest: string,
    nextConfig: UserConfig,
  ): Promise<{
    readonly write: UserConfigWriteResult;
    readonly reconciliation: UserConfigReconciliationResult;
  }> {
    if (!/^[a-f0-9]{64}$/.test(expectedDigest)) {
      throw new UserConfigReconciliationError('expectedDigest must be a lowercase SHA-256 digest');
    }
    const currentText = readPrivateText(this.userConfigPath, uidOptions(this.uid));
    const currentDigest = sha256(currentText);
    if (currentDigest !== expectedDigest) {
      throw new UserConfigRevisionConflict(expectedDigest, currentDigest);
    }
    const validated = parseUserConfig(nextConfig);
    const write = writeUserConfigFile(
      this.userConfigPath,
      validated,
      configFileOptions(this.uid, this.io),
    );
    const reconciliation = await this.checkNow();
    return { write, reconciliation };
  }

  private scheduleCheck(): void {
    if (this.debounceTimer !== undefined) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      void this.checkNow();
    }, this.debounceMs);
    this.debounceTimer.unref?.();
  }

  private async reconcileOnce(): Promise<UserConfigReconciliationResult> {
    const previous = this.status();
    let text: string;
    try {
      text = readPrivateText(this.userConfigPath, uidOptions(this.uid));
    } catch (error) {
      const recorded = this.recordError(
        previous,
        null,
        'read_failed',
        messageOf(error),
      );
      return {
        state: 'failed',
        digest: null,
        error: recorded.error as UserConfigReconciliationErrorRecord,
        record: recorded,
      };
    }
    const digest = sha256(text);
    let config: UserConfig;
    try {
      config = parseUserConfigText(text, this.userConfigPath);
    } catch (error) {
      const recorded = this.recordError(
        previous,
        digest,
        'invalid_config',
        messageOf(error),
      );
      return {
        state: 'invalid',
        digest,
        error: recorded.error as UserConfigReconciliationErrorRecord,
        record: recorded,
      };
    }
    if (digest === previous.reconciledDigest && previous.error === null) {
      if (previous.observedDigest === digest) {
        const result: UserConfigReconciliationResult = {
          state: 'unchanged',
          digest,
          config,
          record: previous,
        };
        this.onStatus?.(result);
        return result;
      }
      const record = this.nextRecord(previous, digest, digest, null);
      writeSidecar(this.instanceRoot, record, configFileOptions(this.uid, this.io));
      const result: UserConfigReconciliationResult = { state: 'unchanged', digest, config, record };
      this.onStatus?.(result);
      return result;
    }

    try {
      await this.apply(config, digest);
    } catch (error) {
      const recorded = this.recordError(previous, digest, 'apply_failed', messageOf(error));
      const result: UserConfigReconciliationResult = {
        state: 'failed',
        digest,
        error: recorded.error as UserConfigReconciliationErrorRecord,
        record: recorded,
      };
      this.onStatus?.(result);
      return result;
    }

    const record = this.nextRecord(previous, digest, digest, null);
    writeSidecar(this.instanceRoot, record, configFileOptions(this.uid, this.io));
    const result: UserConfigReconciliationResult = { state: 'reconciled', digest, config, record };
    this.onStatus?.(result);
    return result;
  }

  private nextRecord(
    previous: UserConfigReconciliationRecord,
    observedDigest: string | null,
    reconciledDigest: string | null,
    error: UserConfigReconciliationErrorRecord | null,
  ): UserConfigReconciliationRecord {
    return {
      schemaVersion: 1,
      observedDigest,
      reconciledDigest,
      error,
      updatedAt: this.now().toISOString(),
    };
  }

  private recordError(
    previous: UserConfigReconciliationRecord,
    digest: string | null,
    code: UserConfigReconciliationErrorRecord['code'],
    message: string,
  ): UserConfigReconciliationRecord {
    const error = { code, message: redactConfigDiagnostic(message) };
    const record = this.nextRecord(previous, digest, previous.reconciledDigest, error);
    writeSidecar(this.instanceRoot, record, configFileOptions(this.uid, this.io));
    return record;
  }
}
