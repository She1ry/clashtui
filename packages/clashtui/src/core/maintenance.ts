/**
 * Manual core install / update / channel switch / rollback (task 7.4).
 *
 * A bin+config journal makes the switch reversible. The current core is only
 * replaced after trusted-digest verification, extracted-size bounds, real
 * version identity and an optional candidate precheck. Subscription refresh has
 * no path into this module: core maintenance is an explicit user action.
 */

import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

import { instancePaths } from '../config/instance.js';
import { isOperationId } from '../config/ids.js';
import { writeAtomicDetailed } from '../config/atomic.js';
import {
  CoreReleaseError,
  extractCoreBinary,
  identifyCore,
  selectCoreAsset,
  type CoreAssetSelection,
  type CoreChannel,
  type ReleaseInfo,
} from './release.js';

export type CoreJournalPhase = 'prepared' | 'switched' | 'committed';

export interface CoreJournal {
  readonly schemaVersion: 1;
  readonly operationId: string;
  readonly phase: CoreJournalPhase;
  readonly previousVersion: string | null;
  readonly previousBinTarget: string | null;
  readonly previousConfigTarget: string | null;
  readonly targetVersion: string;
  readonly createdAt: string;
}

export type CoreOutcome =
  | 'installed'
  | 'rolled_back'
  | 'failed_unchanged'
  | 'failed_restored'
  | 'failed_recovery_required';

export interface CoreFailure {
  readonly code: string;
  readonly message: string;
}

export interface CoreMaintenanceResult {
  readonly outcome: CoreOutcome;
  readonly version: string | null;
  readonly previousVersion: string | null;
  readonly failure: CoreFailure | null;
  readonly journalKept: boolean;
}

export interface CoreServiceControl {
  restart(): Promise<void>;
  health(): Promise<boolean>;
}

/** Read-only core status; no network, no service command, no writes. */
export interface CoreStatusView {
  readonly version: string | null;
  readonly channel: CoreChannel | null;
  readonly sha256: string | null;
  readonly previousVersion: string | null;
  readonly installedAt: string | null;
  readonly binary: string | null;
  /** True when the current binary link resolves to an existing executable. */
  readonly installed: boolean;
  readonly versions: readonly string[];
  readonly journals: readonly {
    readonly operationId: string;
    readonly phase: CoreJournalPhase;
    readonly targetVersion: string;
    readonly previousVersion: string | null;
    readonly createdAt: string;
  }[];
}

export interface CoreMaintenanceDeps {
  readonly now?: () => Date;
  readonly runner?: (
    program: string,
    args: readonly string[],
  ) => Promise<{ readonly exitCode: number | null; readonly stdout: string; readonly stderr: string }>;
  readonly precheck?: (candidateBinary: string) => Promise<void> | void;
}

const VERSION_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function binDir(root: string): string {
  return join(root, 'bin');
}
function versionsDir(root: string): string {
  return join(binDir(root), 'versions');
}
function currentLink(root: string): string {
  return join(binDir(root), 'current');
}
function stateFile(root: string): string {
  return join(binDir(root), 'state.json');
}

function readLink(path: string): string | null {
  try {
    return readlinkSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function atomicLink(target: string, linkPath: string): void {
  const temporary = `${linkPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    unlinkSync(temporary);
  } catch {
    // absent
  }
  symlinkSync(target, temporary);
  renameSync(temporary, linkPath);
}

interface BinState {
  readonly schemaVersion: 1;
  readonly version: string | null;
  readonly channel: CoreChannel | null;
  readonly sha256: string | null;
  readonly previousVersion: string | null;
  readonly installedAt: string | null;
}

function readBinState(root: string): BinState | null {
  const path = stateFile(root);
  if (!existsSync(path)) return null;
  const value = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  if (value['schemaVersion'] !== 1) {
    throw new CoreReleaseError(
      'invalid_version',
      `${path}: unsupported core state schema`,
    );
  }
  const nullable = (key: string): string | null =>
    typeof value[key] === 'string' ? (value[key] as string) : null;
  return {
    schemaVersion: 1,
    version: nullable('version'),
    channel:
      value['channel'] === 'stable' || value['channel'] === 'alpha'
        ? (value['channel'] as CoreChannel)
        : null,
    sha256: nullable('sha256'),
    previousVersion: nullable('previousVersion'),
    installedAt: nullable('installedAt'),
  };
}

function writeBinState(root: string, state: BinState): void {
  mkdirSync(binDir(root), { recursive: true, mode: 0o700 });
  writeAtomicDetailed(stateFile(root), `${JSON.stringify(state, null, 2)}\n`, {
    defaultMode: 0o600,
  });
}

function journalPath(root: string, operationId: string): string {
  return join(root, 'transactions', `core-${operationId}.json`);
}

function writeJournal(root: string, journal: CoreJournal): void {
  mkdirSync(join(root, 'transactions'), { recursive: true, mode: 0o700 });
  writeAtomicDetailed(
    journalPath(root, journal.operationId),
    `${JSON.stringify(journal, null, 2)}\n`,
    { defaultMode: 0o600 },
  );
}

export function readCoreJournal(
  root: string,
  operationId: string,
): CoreJournal | null {
  const path = journalPath(root, operationId);
  if (!existsSync(path)) return null;
  const value = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  if (
    value['schemaVersion'] !== 1 ||
    typeof value['operationId'] !== 'string' ||
    !isOperationId(value['operationId']) ||
    !['prepared', 'switched', 'committed'].includes(value['phase'] as string) ||
    typeof value['targetVersion'] !== 'string'
  ) {
    throw new CoreReleaseError(
      'invalid_archive',
      `${path}: corrupt core transaction journal`,
    );
  }
  const nullable = (key: string): string | null =>
    typeof value[key] === 'string' ? (value[key] as string) : null;
  return {
    schemaVersion: 1,
    operationId: value['operationId'] as string,
    phase: value['phase'] as CoreJournalPhase,
    previousVersion: nullable('previousVersion'),
    previousBinTarget: nullable('previousBinTarget'),
    previousConfigTarget: nullable('previousConfigTarget'),
    targetVersion: value['targetVersion'] as string,
    createdAt: typeof value['createdAt'] === 'string' ? value['createdAt'] : '',
  };
}

export function listCoreJournals(root: string): readonly CoreJournal[] {
  const directory = join(root, 'transactions');
  if (!existsSync(directory)) return [];
  const journals: CoreJournal[] = [];
  for (const name of readdirSync(directory).sort()) {
    const match = name.match(/^core-(op_[0-9a-f]{16}_[0-9a-f]{24})\.json$/);
    if (match === null) continue;
    const journal = readCoreJournal(root, match[1] as string);
    if (journal !== null) journals.push(journal);
  }
  return journals;
}

function clearJournal(root: string, operationId: string): void {
  try {
    unlinkSync(journalPath(root, operationId));
  } catch {
    // already gone
  }
}

export class CoreMaintenance {
  readonly instanceRoot: string;
  private readonly deps: CoreMaintenanceDeps;

  constructor(instanceRoot: string, deps: CoreMaintenanceDeps = {}) {
    this.instanceRoot = instanceRoot;
    this.deps = deps;
  }

  private now(): string {
    return (this.deps.now === undefined ? new Date() : this.deps.now()).toISOString();
  }

  private candidatePath(version: string): string {
    return join(versionsDir(this.instanceRoot), version, 'mihomo');
  }

  /**
   * Read-only view of the installed core; touches nothing and runs no service
   * command, so it is safe for a status command on a live instance.
   */
  status(): CoreStatusView {
    const state = readBinState(this.instanceRoot);
    let versions: string[] = [];
    try {
      versions = readdirSync(versionsDir(this.instanceRoot), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
    } catch {
      versions = [];
    }
    const link = readLink(currentLink(this.instanceRoot));
    // `bin/current` points at a directory that holds `mihomo` (the unit runs
    // `.../bin/current/mihomo`), so the binary is one level below the link.
    const binary =
      link === null ? null : resolve(binDir(this.instanceRoot), link, 'mihomo');
    const installed = binary !== null && existsSync(binary);
    const journals = listCoreJournals(this.instanceRoot).map((journal) => ({
      operationId: journal.operationId,
      phase: journal.phase,
      targetVersion: journal.targetVersion,
      previousVersion: journal.previousVersion,
      createdAt: journal.createdAt,
    }));
    return {
      version: state?.version ?? null,
      channel: state?.channel ?? null,
      sha256: state?.sha256 ?? null,
      previousVersion: state?.previousVersion ?? null,
      installedAt: state?.installedAt ?? null,
      binary: installed ? binary : null,
      installed,
      versions,
      journals,
    };
  }

  /** Install/update/switch channel from one verified release. */
  async install(input: {
    readonly release: ReleaseInfo;
    readonly channel: CoreChannel;
    readonly checksums: Readonly<Record<string, string>>;
    readonly arch?: string;
    readonly download: (url: string) => Promise<Uint8Array>;
    /**
     * The running core to restart and health-check, or `null` when no core
     * service exists yet. With `null` the binary is still verified by digest,
     * real version identity and the candidate pre-check, and the caller becomes
     * responsible for starting it — nothing here claims a healthy core.
     */
    readonly service: CoreServiceControl | null;
    readonly operationId: string;
  }): Promise<CoreMaintenanceResult> {
    if (!isOperationId(input.operationId)) {
      throw new CoreReleaseError(
        'invalid_version',
        `invalid operation ID ${JSON.stringify(input.operationId)}`,
      );
    }
    const selection: CoreAssetSelection = selectCoreAsset(input.release, {
      channel: input.channel,
      checksums: input.checksums,
      ...(input.arch === undefined ? {} : { arch: input.arch }),
    });
    const current = readBinState(this.instanceRoot);
    let binary: Buffer;
    try {
      const downloaded = await input.download(selection.assetUrl);
      binary = extractCoreBinary({
        bytes: downloaded,
        expectedSha256: selection.sha256,
      });
    } catch (error) {
      return this.failed('failed_unchanged', error, current?.version ?? null);
    }

    const destination = this.candidatePath(selection.version);
    mkdirSync(join(versionsDir(this.instanceRoot), selection.version), {
      recursive: true,
      mode: 0o700,
    });
    chmodSync(join(versionsDir(this.instanceRoot), selection.version), 0o700);
    if (existsSync(destination)) {
      const existing = readFileSync(destination);
      if (!existing.equals(binary)) {
        return this.failed(
          'failed_unchanged',
          new CoreReleaseError(
            'digest_mismatch',
            `a different core binary already exists for version ${selection.version}`,
          ),
          current?.version ?? null,
        );
      }
    } else {
      writeFileSync(destination, binary, { mode: 0o755 });
      chmodSync(destination, 0o755);
    }

    try {
      if (this.deps.runner !== undefined) {
        await identifyCore({
          runner: this.deps.runner,
          binaryPath: destination,
          expectedVersion: selection.version,
        });
      }
      if (this.deps.precheck !== undefined) {
        await this.deps.precheck(destination);
      }
    } catch (error) {
      rmSync(join(versionsDir(this.instanceRoot), selection.version), {
        recursive: true,
        force: true,
      });
      return this.failed('failed_unchanged', error, current?.version ?? null);
    }

    const previousBinTarget = readLink(currentLink(this.instanceRoot));
    const previousConfigTarget = readLink(
      join(this.instanceRoot, 'runtime', 'current'),
    );
    let journal: CoreJournal = {
      schemaVersion: 1,
      operationId: input.operationId,
      phase: 'prepared',
      previousVersion: current?.version ?? null,
      previousBinTarget,
      previousConfigTarget,
      targetVersion: selection.version,
      createdAt: this.now(),
    };
    writeJournal(this.instanceRoot, journal);
    // `bin/current` is the directory link consumed by foreground/service
    // launchers as `bin/current/mihomo`, so publish the version directory.
    const target = resolve(versionsDir(this.instanceRoot), selection.version);
    try {
      atomicLink(target, currentLink(this.instanceRoot));
      journal = { ...journal, phase: 'switched' };
    } catch (error) {
      clearJournal(this.instanceRoot, input.operationId);
      return this.failed(
        'failed_unchanged',
        error,
        previousBinTarget === null ? null : (current?.version ?? null),
      );
    }
    writeJournal(this.instanceRoot, journal);
    if (input.service !== null) {
      try {
        await input.service.restart();
        if (!(await input.service.health())) {
          throw new Error('the new core did not become healthy');
        }
      } catch (error) {
        return this.restoreAfterFailure(
          journal,
          input.service,
          error,
        );
      }
    }
    writeBinState(this.instanceRoot, {
      schemaVersion: 1,
      version: selection.version,
      channel: selection.channel,
      sha256: selection.sha256,
      previousVersion: current?.version ?? null,
      installedAt: this.now(),
    });
    journal = { ...journal, phase: 'committed' };
    writeJournal(this.instanceRoot, journal);
    clearJournal(this.instanceRoot, input.operationId);
    return {
      outcome: 'installed',
      version: selection.version,
      previousVersion: current?.version ?? null,
      failure: null,
      journalKept: false,
    };
  }

  /** Explicit rollback to the recorded previous version. */
  async rollback(input: {
    readonly operationId: string;
    readonly service: CoreServiceControl;
  }): Promise<CoreMaintenanceResult> {
    const current = readBinState(this.instanceRoot);
    const previous = current?.previousVersion ?? null;
    if (current === null || current.version === null || previous === null) {
      return {
        outcome: 'failed_unchanged',
        version: current?.version ?? null,
        previousVersion: previous,
        failure: {
          code: 'no_previous_version',
          message: 'there is no recorded previous core version to roll back to',
        },
        journalKept: false,
      };
    }
    let journal: CoreJournal = {
      schemaVersion: 1,
      operationId: input.operationId,
      phase: 'prepared',
      previousVersion: current.version,
      previousBinTarget: readLink(currentLink(this.instanceRoot)),
      previousConfigTarget: readLink(
        join(this.instanceRoot, 'runtime', 'current'),
      ),
      targetVersion: previous,
      createdAt: this.now(),
    };
    writeJournal(this.instanceRoot, journal);
    try {
      atomicLink(
        resolve(versionsDir(this.instanceRoot), previous),
        currentLink(this.instanceRoot),
      );
      journal = { ...journal, phase: 'switched' };
      writeJournal(this.instanceRoot, journal);
      await input.service.restart();
      if (!(await input.service.health())) {
        throw new Error('the rolled-back core did not become healthy');
      }
    } catch (error) {
      return this.restoreAfterFailure(journal, input.service, error);
    }
    writeBinState(this.instanceRoot, {
      schemaVersion: 1,
      version: previous,
      channel: current.channel,
      sha256: null,
      previousVersion: current.version,
      installedAt: this.now(),
    });
    journal = { ...journal, phase: 'committed' };
    writeJournal(this.instanceRoot, journal);
    clearJournal(this.instanceRoot, input.operationId);
    return {
      outcome: 'rolled_back',
      version: previous,
      previousVersion: current.version,
      failure: null,
      journalKept: false,
    };
  }

  private failed(
    outcome: CoreOutcome,
    error: unknown,
    previousVersion: string | null,
  ): CoreMaintenanceResult {
    return {
      outcome,
      version: previousVersion,
      previousVersion,
      failure: {
        code:
          error instanceof CoreReleaseError
            ? error.code
            : (error as { code?: string }).code ?? 'core_install_failed',
        message: messageOf(error),
      },
      journalKept: false,
    };
  }

  /** Restore the previous bin/config pair after a failed switch. */
  private async restoreAfterFailure(
    journal: CoreJournal,
    service: CoreServiceControl,
    error: unknown,
  ): Promise<CoreMaintenanceResult> {
    try {
      this.restorePointers(journal);
      await service.restart();
      if (!(await service.health())) {
        throw new Error('the restored core did not become healthy');
      }
    } catch (restoreError) {
      return {
        outcome: 'failed_recovery_required',
        version: journal.previousVersion,
        previousVersion: journal.previousVersion,
        failure: {
          code: 'recovery_required',
          message: `switch failed (${messageOf(error)}); restoring the previous core is uncertain (${messageOf(restoreError)})`,
        },
        journalKept: true,
      };
    }
    clearJournal(this.instanceRoot, journal.operationId);
    return {
      outcome: 'failed_restored',
      version: journal.previousVersion,
      previousVersion: journal.previousVersion,
      failure: {
        code:
          error instanceof CoreReleaseError
            ? error.code
            : (error as { code?: string }).code ?? 'core_switch_failed',
        message: messageOf(error),
      },
      journalKept: false,
    };
  }

  private restorePointers(journal: CoreJournal): void {
    if (journal.previousBinTarget === null) {
      try {
        unlinkSync(currentLink(this.instanceRoot));
      } catch {
        // absent
      }
    } else {
      atomicLink(journal.previousBinTarget, currentLink(this.instanceRoot));
    }
    const configLink = join(this.instanceRoot, 'runtime', 'current');
    const currentConfig = readLink(configLink);
    if (currentConfig !== journal.previousConfigTarget) {
      if (journal.previousConfigTarget === null) {
        try {
          unlinkSync(configLink);
        } catch {
          // absent
        }
      } else {
        atomicLink(journal.previousConfigTarget, configLink);
      }
    }
  }

  /**
   * Startup reconciliation: an uncommitted switch is restored; an uncertain
   * restore blocks further core maintenance instead of claiming success.
   */
  async recoverOnStartup(input: {
    readonly service: CoreServiceControl;
  }): Promise<readonly CoreMaintenanceResult[]> {
    const results: CoreMaintenanceResult[] = [];
    for (const journal of listCoreJournals(this.instanceRoot)) {
      if (journal.phase === 'committed') {
        clearJournal(this.instanceRoot, journal.operationId);
        results.push({
          outcome: 'installed',
          version: journal.targetVersion,
          previousVersion: journal.previousVersion,
          failure: null,
          journalKept: false,
        });
        continue;
      }
      const current = readLink(currentLink(this.instanceRoot));
      if (journal.phase === 'prepared' && current === journal.previousBinTarget) {
        clearJournal(this.instanceRoot, journal.operationId);
        results.push({
          outcome: 'failed_unchanged',
          version: journal.previousVersion,
          previousVersion: journal.previousVersion,
          failure: {
            code: 'interrupted',
            message: 'the core switch never changed the current binary',
          },
          journalKept: false,
        });
        continue;
      }
      results.push(await this.restoreAfterFailure(journal, input.service, new Error('uncommitted core switch')));
    }
    return results;
  }
}
