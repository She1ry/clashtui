/**
 * Locked config deployment transaction (`extensions/deploy.rs`).
 *
 * The caller holds the config-apply lock for the whole operation, including
 * the persistence callback and snapshot write. This module owns:
 *
 *   read old -> conflict checks -> private temp -> pre-check -> private backup
 *   -> re-check -> atomic commit -> reload + health -> persist callback
 *   -> rollback with an honest status on any failure.
 *
 * All external effects (pre-check, reload, health, persist) are injected so the
 * transaction can be tested with fake cores/controllers without touching a
 * live proxy.
 */

import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
  chmodSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, dirname, extname } from 'node:path';
import { parseDocument } from 'yaml';

type JsonMap = Record<string, unknown>;

export const ApplyStatus = {
  AppliedConfirmed: 'applied_confirmed',
  AppliedUnconfirmed: 'applied_unconfirmed',
  FailedUnchanged: 'failed_unchanged',
  FailedDiskRestoredRuntimeUnknown: 'failed_disk_restored_runtime_unknown',
  FailedRecoveryRequired: 'failed_recovery_required',
} as const;

export type ApplyStatus = (typeof ApplyStatus)[keyof typeof ApplyStatus];

export function isSuccessStatus(status: ApplyStatus): boolean {
  return (
    status === ApplyStatus.AppliedConfirmed ||
    status === ApplyStatus.AppliedUnconfirmed
  );
}

export interface HealthOutcome {
  readonly apiHealthy: boolean;
  readonly switchConfirmed: boolean;
}

export interface RestoreReport {
  readonly diskRestored: boolean;
  readonly runtimeReloadOk: boolean;
  readonly runtimeFieldsConfirmed: boolean;
}

export interface DeployOutcome {
  readonly status: ApplyStatus;
  readonly switchConfirmed: boolean;
}

/** Best-effort fingerprint of comparable `/configs` fields. */
export interface Fingerprint {
  readonly mode?: string;
  readonly mixedPort?: number;
  readonly port?: number;
  readonly socksPort?: number;
}

/** Extract the comparable fields from a candidate mapping. */
export function fingerprintFromMapping(mapping: JsonMap): Fingerprint {
  const stringValue = (value: unknown): string | undefined =>
    typeof value === 'string' ? value : undefined;
  const numberValue = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isInteger(value) ? value : undefined;
  const result: {
    mode?: string;
    mixedPort?: number;
    port?: number;
    socksPort?: number;
  } = {};
  const mode = stringValue(mapping['mode']);
  if (mode !== undefined) result.mode = mode;
  const mixedPort = numberValue(mapping['mixed-port']);
  if (mixedPort !== undefined) result.mixedPort = mixedPort;
  const port = numberValue(mapping['port']);
  if (port !== undefined) result.port = port;
  const socksPort = numberValue(mapping['socks-port']);
  if (socksPort !== undefined) result.socksPort = socksPort;
  return result;
}

export function hasComparableFields(fingerprint: Fingerprint): boolean {
  return (
    fingerprint.mode !== undefined ||
    fingerprint.mixedPort !== undefined ||
    fingerprint.port !== undefined ||
    fingerprint.socksPort !== undefined
  );
}

/** Compare a fingerprint with a controller `/configs` object. */
export function fingerprintMatches(
  fingerprint: Fingerprint,
  config: unknown,
): boolean {
  if (typeof config !== 'object' || config === null) return false;
  const object = config as JsonMap;
  const portValue = (key: string): number | undefined => {
    // The controller reports the config keys exactly as written in the file
    // ("mixed-port"), while some releases answered with underscores
    // ("mixed_port"). Accepting only one spelling made every switch read as
    // unconfirmed even when the reload had succeeded.
    const value =
      object[key] ??
      object[key.replace(/_/g, '-')] ??
      object[key.replace(/-/g, '_')];
    if (typeof value === 'number') return value;
    if (typeof value === 'string' && value.trim() !== '') {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : undefined;
    }
    return undefined;
  };

  let any = false;
  if (fingerprint.mode !== undefined) {
    any = true;
    const actual = object['mode'];
    if (
      typeof actual !== 'string' ||
      actual.toLowerCase() !== fingerprint.mode.toLowerCase()
    ) {
      return false;
    }
  }
  if (fingerprint.mixedPort !== undefined) {
    any = true;
    if (portValue('mixed_port') !== fingerprint.mixedPort) return false;
  }
  if (fingerprint.port !== undefined) {
    any = true;
    if (portValue('port') !== fingerprint.port) return false;
  }
  if (fingerprint.socksPort !== undefined) {
    any = true;
    if (portValue('socks_port') !== fingerprint.socksPort) return false;
  }
  return any;
}

export interface Callbacks {
  readonly check: (candidatePath: string) => void | Promise<void>;
  readonly reload: (targetPath: string) => void | Promise<void>;
  readonly health: (
    fingerprint: Fingerprint,
  ) => HealthOutcome | Promise<HealthOutcome>;
}

export interface DeployOptions {
  /** Bytes captured under the lock before candidate preparation. */
  readonly expectedLive?: Uint8Array;
  /** DB/snapshot persistence; runs only after a confirmed reload. */
  readonly persist?: () => void | Promise<void>;
}

/** Structured apply failure; the message is safe to show to users. */
export class ApplyFailure extends Error {
  readonly status: ApplyStatus;
  readonly causeText: string;
  readonly backup: string | undefined;
  readonly restore: RestoreReport | undefined;
  readonly dbUnchanged: boolean;

  constructor(
    status: ApplyStatus,
    causeText: string,
    backup: string | undefined,
    restore: RestoreReport | undefined,
    dbUnchanged: boolean,
  ) {
    super(renderFailure(status, causeText, backup, restore, dbUnchanged));
    this.name = 'ApplyFailure';
    this.status = status;
    this.causeText = causeText;
    this.backup = backup;
    this.restore = restore;
    this.dbUnchanged = dbUnchanged;
  }
}

function renderFailure(
  status: ApplyStatus,
  cause: string,
  backup: string | undefined,
  restore: RestoreReport | undefined,
  dbUnchanged: boolean,
): string {
  let text = `config apply failed [${status}]: ${cause}`;
  const dbText = dbUnchanged
    ? 'unchanged'
    : 'unknown (DB write failed; may be partially written)';
  if (status === ApplyStatus.FailedUnchanged) {
    text += '\n  disk: unchanged; runtime: unchanged; db: unchanged';
  } else if (status === ApplyStatus.FailedDiskRestoredRuntimeUnknown) {
    const report = restore ?? {
      diskRestored: false,
      runtimeReloadOk: false,
      runtimeFieldsConfirmed: false,
    };
    text +=
      '\n  disk: previous config restored; runtime: reloaded old config, ' +
      `full state unknown (field match: ${
        report.runtimeFieldsConfirmed ? 'yes (limited)' : 'not confirmed'
      }); db: ${dbText}`;
    if (backup !== undefined) text += `\n  backup kept at ${backup}`;
  } else if (status === ApplyStatus.FailedRecoveryRequired) {
    const report = restore ?? {
      diskRestored: false,
      runtimeReloadOk: false,
      runtimeFieldsConfirmed: false,
    };
    text +=
      `\n  disk restored: ${report.diskRestored ? 'yes' : 'NO'}; ` +
      `runtime reload: ${report.runtimeReloadOk ? 'ok' : 'NOT ok'}; db: ${dbText}`;
    if (backup !== undefined) {
      text += `\n  backup kept at ${backup} (manual recovery may be needed)`;
    }
  }
  return text;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface OldFile {
  readonly bytes: Buffer;
  readonly mode: number;
}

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
    throw new ApplyFailure(
      ApplyStatus.FailedUnchanged,
      `Failed to resolve symlinked config path ${target}: ${messageOf(error)}`,
      undefined,
      undefined,
      true,
    );
  }
}

function readOld(target: string): OldFile | undefined {
  let info;
  try {
    info = statSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new ApplyFailure(
      ApplyStatus.FailedUnchanged,
      `Failed to stat config target ${target}: ${messageOf(error)}`,
      undefined,
      undefined,
      true,
    );
  }
  if (!info.isFile()) {
    throw new ApplyFailure(
      ApplyStatus.FailedUnchanged,
      `config target is not a regular file: ${target}`,
      undefined,
      undefined,
      true,
    );
  }
  let bytes: Buffer;
  try {
    bytes = readFileSync(target);
  } catch (error) {
    throw new ApplyFailure(
      ApplyStatus.FailedUnchanged,
      `Failed to read old config ${target}: ${messageOf(error)}`,
      undefined,
      undefined,
      true,
    );
  }
  return { bytes, mode: info.mode & 0o7777 };
}

function randomSuffix(): string {
  return randomBytes(6).toString('hex');
}

function createTemp(parent: string, data: Uint8Array, suffix: string): string {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const path = `${parent}/.clashtui-candidate-${process.pid}-${randomSuffix()}${suffix}`;
    let descriptor;
    try {
      descriptor = openSync(path, 'wx', 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw new Error(
        `Failed to create temp config in ${parent}: ${messageOf(error)}`,
      );
    }
    try {
      writeSync(descriptor, data);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    return path;
  }
  throw new Error(`Could not allocate a unique temp config file in ${parent}`);
}

function fsyncParent(target: string): void {
  try {
    const descriptor = openSync(dirname(target), 'r');
    try {
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
  } catch {
    // Best effort, like the Rust implementation.
  }
}

function commit(tmp: string, target: string, mode: number): void {
  chmodSync(tmp, mode);
  renameSync(tmp, target);
  fsyncParent(target);
}

function writePrivateBackup(path: string, data: Uint8Array): void {
  const parent = dirname(path);
  mkdirSync(parent, { recursive: true });
  const tmp = createTemp(parent, data, '.bak');
  try {
    renameSync(tmp, path);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      // Ignore cleanup failure.
    }
    throw new Error(
      `Failed to install private backup ${path}: ${messageOf(error)}`,
    );
  }
}

function fingerprintFromBytes(bytes: Buffer): Fingerprint {
  try {
    const document = parseDocument(bytes.toString('utf8'));
    const value = document.toJS({ mapAsMap: false });
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      return fingerprintFromMapping(value as JsonMap);
    }
  } catch {
    // Empty fingerprint; health can only report unconfirmed.
  }
  return {};
}

async function rollback(
  target: string,
  old: OldFile | undefined,
  callbacks: Callbacks,
): Promise<RestoreReport> {
  if (old === undefined) {
    let diskRestored = true;
    try {
      unlinkSync(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        diskRestored = false;
      }
    }
    return {
      diskRestored,
      runtimeReloadOk: false,
      runtimeFieldsConfirmed: false,
    };
  }

  const parent = dirname(target);
  let diskRestored = false;
  try {
    const tmp = createTemp(parent, old.bytes, extname(target) || '.yaml');
    try {
      commit(tmp, target, old.mode);
    } catch (error) {
      try {
        unlinkSync(tmp);
      } catch {
        // Ignore cleanup failure.
      }
      throw error;
    }
    diskRestored = true;
  } catch {
    return { diskRestored: false, runtimeReloadOk: false, runtimeFieldsConfirmed: false };
  }

  try {
    await callbacks.reload(target);
  } catch {
    return { diskRestored: true, runtimeReloadOk: false, runtimeFieldsConfirmed: false };
  }

  let runtimeFieldsConfirmed = false;
  try {
    const outcome = await callbacks.health(fingerprintFromBytes(old.bytes));
    runtimeFieldsConfirmed = outcome.apiHealthy && outcome.switchConfirmed;
  } catch {
    runtimeFieldsConfirmed = false;
  }
  return {
    diskRestored: true,
    runtimeReloadOk: true,
    runtimeFieldsConfirmed,
  };
}

function rollbackStatus(report: RestoreReport): ApplyStatus {
  return report.diskRestored && report.runtimeReloadOk
    ? ApplyStatus.FailedDiskRestoredRuntimeUnknown
    : ApplyStatus.FailedRecoveryRequired;
}

function failure(
  status: ApplyStatus,
  cause: string,
  backup: string | undefined = undefined,
  restore: RestoreReport | undefined = undefined,
  dbUnchanged = true,
): ApplyFailure {
  return new ApplyFailure(status, cause, backup, restore, dbUnchanged);
}

/**
 * Apply pre-serialized candidate bytes while the caller holds the config lock.
 *
 * `target` is the original (possibly symlinked) live path; `expectedLive` is
 * the bytes captured under the lock before candidate preparation. Any failure
 * either leaves the old state untouched or runs the rollback path and reports
 * exactly what was restored.
 */
export async function deployLockedBytes(
  bytes: Uint8Array,
  target: string,
  fingerprint: Fingerprint,
  callbacks: Callbacks,
  options: DeployOptions = {},
): Promise<DeployOutcome> {
  const effective = effectiveTarget(target);
  const parent = dirname(effective);
  try {
    mkdirSync(parent, { recursive: true });
  } catch (error) {
    throw failure(
      ApplyStatus.FailedUnchanged,
      `failed to create config dir ${parent}: ${messageOf(error)}`,
    );
  }

  const old = readOld(effective);

  if (options.expectedLive !== undefined) {
    const matches =
      old !== undefined &&
      old.bytes.length === options.expectedLive.length &&
      Buffer.compare(old.bytes, Buffer.from(options.expectedLive)) === 0;
    if (!matches) {
      throw failure(
        ApplyStatus.FailedUnchanged,
        'the live config changed while the candidate was being prepared; another ' +
          'program appears to be writing it without the config lock, so this apply was ' +
          'refused instead of overwriting unknown changes',
      );
    }
  }

  const suffix = extname(effective) === '' ? '.yaml' : extname(effective);
  let tmp: string | undefined;
  let committed = false;

  try {
    try {
      tmp = createTemp(parent, bytes, suffix);
    } catch (error) {
      throw failure(ApplyStatus.FailedUnchanged, messageOf(error));
    }

    try {
      await callbacks.check(tmp);
    } catch (error) {
      throw failure(
        ApplyStatus.FailedUnchanged,
        `config pre-check failed: ${messageOf(error)}`,
      );
    }

    let backup: string | undefined;
    if (old !== undefined) {
      backup = `${effective}.bak`;
      try {
        writePrivateBackup(backup, old.bytes);
      } catch (error) {
        throw failure(
          ApplyStatus.FailedUnchanged,
          `failed to write a private backup ${backup}: ${messageOf(error)}`,
        );
      }
    }

    let beforeCommit: OldFile | undefined;
    try {
      beforeCommit = readOld(effective);
    } catch (error) {
      throw failure(
        ApplyStatus.FailedUnchanged,
        messageOf(error),
        backup,
        undefined,
        true,
      );
    }

    const unchanged =
      (old === undefined && beforeCommit === undefined) ||
      (old !== undefined &&
        beforeCommit !== undefined &&
        old.bytes.equals(beforeCommit.bytes));
    if (!unchanged) {
      throw failure(
        ApplyStatus.FailedUnchanged,
        'the live config changed between pre-check and commit; refusing to overwrite it',
        backup,
      );
    }

    try {
      commit(tmp, effective, old?.mode ?? 0o644);
      committed = true;
      tmp = undefined;
    } catch (error) {
      throw failure(
        ApplyStatus.FailedUnchanged,
        `atomic commit failed before the new config became live: ${messageOf(error)}`,
        undefined,
        undefined,
        true,
      );
    }

    let health: HealthOutcome;
    try {
      await callbacks.reload(target);
      health = await callbacks.health(fingerprint);
      if (!health.apiHealthy) {
        throw new Error('runtime health check did not pass');
      }
    } catch (error) {
      const restore = await rollback(effective, old, callbacks);
      throw failure(
        rollbackStatus(restore),
        messageOf(error),
        backup,
        restore,
        true,
      );
    }

    if (options.persist !== undefined) {
      try {
        await options.persist();
      } catch (error) {
        const restore = await rollback(effective, old, callbacks);
        throw failure(
          rollbackStatus(restore),
          `database update failed after the new config was live: ${messageOf(error)}`,
          backup,
          restore,
          true,
        );
      }
    }

    return {
      status: health.switchConfirmed
        ? ApplyStatus.AppliedConfirmed
        : ApplyStatus.AppliedUnconfirmed,
      switchConfirmed: health.switchConfirmed,
    };
  } finally {
    if (!committed && tmp !== undefined) {
      try {
        unlinkSync(tmp);
      } catch {
        // Ignore cleanup failure.
      }
    }
  }
}
