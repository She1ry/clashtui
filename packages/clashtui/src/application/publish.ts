/**
 * Journal-coordinated generation/state publication (design §6).
 *
 * Commit sequence under the stable publish gate and the state lock:
 *
 *  1. verify the authoritative revision, the prepared generation and the
 *     pointer against the values captured at preparation;
 *  2. write + fsync the journal (previous revision/pointer/generation and a
 *     private copy of the previous state);
 *  3. run the core pre-check;
 *  4. record the publishing phase, then atomically switch `runtime/current`;
 *  5. reload or restart, then verify runtime evidence;
 *  6. atomically replace `state/current.json` — the commit point;
 *  7. mark the journal committed, clear it and release.
 *
 * A failure before step 6 restores the pointer and reports what was actually
 * restored. A directory-fsync failure after step 6 is a durability warning, not
 * a failed publish. An automatic refresh that would need a restart commits
 * `pending_restart` without touching the pointer or the core.
 */

import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  readlinkSync,
  renameSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { writeAtomicDetailed, type AtomicIo } from '../config/atomic.js';
import { isOperationId } from '../config/ids.js';
import {
  PRIVATE_FILE_MODE,
  ensurePrivateDir,
  generationConfigPath,
  generationDir,
  instancePaths,
  resolveWithin,
} from '../config/instance.js';
import {
  StateV2Error,
  parseStateV2,
  readStateV2,
  serializeStateV2,
  type StateV2,
} from '../config/state-v2.js';
import {
  PublishGate,
  type InstanceLockOptions,
} from '../config/publish-lock.js';
import {
  fingerprintFromMapping,
  type Fingerprint,
  type HealthOutcome,
} from '../extensions/deploy.js';
import {
  GenerationError,
  verifyGeneration,
  type BuiltGeneration,
} from './generation.js';
import {
  PUBLISH_JOURNAL_SCHEMA_VERSION,
  JournalError,
  clearPublishJournal,
  journalPath,
  matchedFieldNames,
  listPublishJournals,
  publishJournalPhase,
  stateAfterPublish,
  stateWithSavedGeneration,
  writePublishJournal,
  type PublishJournal,
  type PublishOutcomeKind,
  type PlannedServiceAction,
  isCommittedOutcome,
} from './journal.js';

/** Stable precondition/conflict failure codes (mapped to IPC error codes). */
export type PublishConflictCode =
  | 'revision_conflict'
  | 'live_pointer_changed'
  | 'invalid_precondition'
  | 'state_missing'
  | 'generation_invalid'
  | 'recovery_required';

export class PublishConflictError extends Error {
  readonly code: PublishConflictCode;

  constructor(code: PublishConflictCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PublishConflictError';
    this.code = code;
  }
}

export interface PublishHooks {
  readonly beforeJournal?: () => void | Promise<void>;
  readonly beforePointer?: () => void | Promise<void>;
  readonly afterPointer?: () => void | Promise<void>;
  readonly beforeStateCommit?: () => void | Promise<void>;
  readonly afterStateCommit?: () => void | Promise<void>;
  readonly beforeJournalClear?: () => void | Promise<void>;
}

/** Runtime adapter; production wraps `createMihomoCallbacks` + service control. */
export interface PublishRuntime {
  readonly check: (configPath: string) => Promise<void> | void;
  readonly reload: (configPath: string) => Promise<void> | void;
  readonly health: (
    fingerprint: Fingerprint,
  ) => Promise<HealthOutcome> | HealthOutcome;
  /** Required only when a restart is actually needed and allowed. */
  readonly restart?: () => Promise<void> | void;
  readonly isCoreRunning: () => Promise<boolean> | boolean;
}

export interface PublishRequest {
  readonly instanceRoot: string;
  readonly generation: BuiltGeneration;
  readonly operationId: string;
  /** State revision captured during preparation. */
  readonly expectedRevision: number;
  /** Raw pointer target captured during preparation; `null` = absent. */
  readonly expectedPointer: string | null;
  /** Manual operations may restart only when explicitly allowed. */
  readonly mode: 'manual' | 'automatic';
  readonly requiresRestart: boolean;
  readonly allowRestart?: boolean;
  readonly runtime: PublishRuntime;
  readonly now?: string;
  readonly hooks?: PublishHooks;
  readonly io?: AtomicIo;
  readonly lockOptions?: InstanceLockOptions;
  /** Skip the core pre-check (only for isolated recovery/tests). */
  readonly skipCheck?: boolean;
  /** Final state adjustment committed atomically with the publish. */
  readonly mutateState?: (state: StateV2) => StateV2;
}

/** Raw target of `runtime/current`; `null` when no pointer exists. */
export function readPointerTarget(instanceRoot: string): string | null {
  try {
    return readlinkSync(join(instanceRoot, 'runtime', 'current'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export interface PublicationFailure {
  readonly code: string;
  readonly message: string;
}

export interface PublicationResult {
  readonly outcome: PublishOutcomeKind;
  readonly generationId: string;
  readonly committed: boolean;
  readonly previousState: StateV2;
  readonly state: StateV2;
  readonly switchConfirmed: boolean;
  readonly matchedFields: readonly string[];
  readonly restartRequired: boolean;
  readonly durabilityWarnings: readonly string[];
  readonly journal: PublishJournal | null;
  readonly failure: PublicationFailure | null;
}

interface PointerState {
  readonly present: boolean;
  readonly target: string | null;
}

export function managedPointerPath(instanceRoot: string): string {
  return instancePaths(instanceRoot).runtimeCurrent;
}

/** Read the managed pointer without creating or repairing anything. */
export function readManagedPointer(linkPath: string): PointerState {
  let info;
  try {
    info = lstatSync(linkPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { present: false, target: null };
    }
    throw new PublishConflictError(
      'invalid_precondition',
      `Failed to inspect runtime pointer ${linkPath}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  if (!info.isSymbolicLink()) {
    throw new PublishConflictError(
      'invalid_precondition',
      `runtime pointer ${linkPath} is not a symlink; refusing to treat it as managed state`,
    );
  }
  let target: string;
  try {
    target = readlinkSync(linkPath);
  } catch (error) {
    throw new PublishConflictError(
      'invalid_precondition',
      `Failed to read runtime pointer ${linkPath}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  return { present: true, target };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fsyncDirectory(directory: string): string | null {
  try {
    const descriptor = openSync(directory, 'r');
    try {
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    return null;
  } catch (error) {
    return `committed pointer change in ${directory} but could not fsync the directory: ${messageOf(error)}; durability is unconfirmed`;
  }
}

/** Validate that a raw pointer target resolves inside `generations/`. */
export function assertManagedPointerTarget(
  instanceRoot: string,
  target: string,
): string {
  const runtimeDir = instancePaths(instanceRoot).runtimeDir;
  const resolved = resolve(runtimeDir, target);
  const generations = instancePaths(instanceRoot).generationsDir;
  const relative = resolved.startsWith(`${generations}/`);
  if (!relative) {
    throw new PublishConflictError(
      'invalid_precondition',
      `runtime pointer target ${JSON.stringify(target)} does not resolve inside ${generations}`,
    );
  }
  if (!existsSync(resolved)) {
    throw new PublishConflictError(
      'invalid_precondition',
      `runtime pointer target ${JSON.stringify(target)} does not exist`,
    );
  }
  return resolved;
}

function installSymlink(linkPath: string, target: string): string | null {
  const directory = dirname(linkPath);
  ensurePrivateDir(directory);
  const temporary = resolveWithin(
    directory,
    `.current.tmp-${String(process.pid)}-${randomBytes(4).toString('hex')}`,
  );
  try {
    symlinkSync(target, temporary);
    renameSync(temporary, linkPath);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      // Ignore cleanup failure.
    }
    throw new PublishConflictError(
      'invalid_precondition',
      `Failed to switch runtime pointer ${linkPath}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  return fsyncDirectory(directory);
}

/** Atomically point `runtime/current` at a generation's config. */
export function switchManagedPointer(
  instanceRoot: string,
  generationId: string,
): string | null {
  const target = `../generations/${generationId}/config.yaml`;
  const configPath = generationConfigPath(instanceRoot, generationId);
  if (!existsSync(configPath)) {
    throw new PublishConflictError(
      'invalid_precondition',
      `cannot point runtime/current at missing generation config ${configPath}`,
    );
  }
  return installSymlink(managedPointerPath(instanceRoot), target);
}

/** Restore the captured pointer target (or remove the link when absent). */
export function restoreManagedPointer(
  instanceRoot: string,
  previousTarget: string | null,
): void {
  const linkPath = managedPointerPath(instanceRoot);
  if (previousTarget === null) {
    try {
      unlinkSync(linkPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new JournalError(
          `Failed to remove runtime pointer ${linkPath}: ${messageOf(error)}`,
          { cause: error },
        );
      }
    }
    return;
  }
  assertManagedPointerTarget(instanceRoot, previousTarget);
  installSymlink(linkPath, previousTarget);
}

interface RuntimeRollback {
  readonly pointerRestored: boolean;
  readonly runtimeReloadOk: boolean;
  readonly detail: string | null;
}

async function rollbackRuntime(
  request: PublishRequest,
  previousPointer: string | null,
): Promise<RuntimeRollback> {
  let pointerRestored = false;
  try {
    restoreManagedPointer(request.instanceRoot, previousPointer);
    pointerRestored = true;
  } catch (error) {
    return {
      pointerRestored: false,
      runtimeReloadOk: false,
      detail: `pointer restore failed: ${messageOf(error)}`,
    };
  }
  let runtimeReloadOk = true;
  let detail: string | null = null;
  try {
    if (await request.runtime.isCoreRunning()) {
      if (previousPointer !== null) {
        // The restored pointer is what the core can address; validate the target
        // first, then reload the pointer so a rollback never depends on a path
        // the core refuses to read.
        assertManagedPointerTarget(request.instanceRoot, previousPointer);
        await request.runtime.reload(managedPointerPath(request.instanceRoot));
      }
    }
  } catch (error) {
    runtimeReloadOk = false;
    detail = `reloading the previous config failed: ${messageOf(error)}`;
  }
  return { pointerRestored, runtimeReloadOk, detail };
}

function failureResult(input: {
  readonly outcome: PublishOutcomeKind;
  readonly code: string;
  readonly message: string;
  readonly previousState: StateV2;
  readonly generationId: string;
  readonly restartRequired: boolean;
  readonly matchedFields: readonly string[];
  readonly durabilityWarnings: readonly string[];
  readonly journal: PublishJournal | null;
}): PublicationResult {
  return {
    outcome: input.outcome,
    generationId: input.generationId,
    committed: false,
    previousState: input.previousState,
    state: input.previousState,
    switchConfirmed: false,
    matchedFields: input.matchedFields,
    restartRequired: input.restartRequired,
    durabilityWarnings: input.durabilityWarnings,
    journal: input.journal,
    failure: { code: input.code, message: input.message },
  };
}

function successResult(input: {
  readonly outcome: PublishOutcomeKind;
  readonly previousState: StateV2;
  readonly state: StateV2;
  readonly generationId: string;
  readonly switchConfirmed: boolean;
  readonly matchedFields: readonly string[];
  readonly restartRequired: boolean;
  readonly durabilityWarnings: readonly string[];
}): PublicationResult {
  return {
    outcome: input.outcome,
    generationId: input.generationId,
    committed: true,
    previousState: input.previousState,
    state: input.state,
    switchConfirmed: input.switchConfirmed,
    matchedFields: input.matchedFields,
    restartRequired: input.restartRequired,
    durabilityWarnings: input.durabilityWarnings,
    journal: null,
    failure: null,
  };
}

function stateText(state: StateV2): string {
  try {
    return serializeStateV2(state);
  } catch (error) {
    throw new PublishConflictError(
      'invalid_precondition',
      `refusing to commit an invalid state: ${messageOf(error)}`,
      { cause: error },
    );
  }
}

/**
 * Publish a prepared generation.
 *
 * Throws `PublishConflictError` for preconditions that must not be retried
 * blindly (stale revision, externally changed pointer, invalid generation).
 * Ordinary deployment failures are returned as `committed: false` with the
 * exact outcome classification.
 */
export async function publishGeneration(
  request: PublishRequest,
): Promise<PublicationResult> {
  if (!isOperationId(request.operationId)) {
    throw new PublishConflictError(
      'invalid_precondition',
      `invalid operation ID ${JSON.stringify(request.operationId)}`,
    );
  }
  if (!Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 0) {
    throw new PublishConflictError(
      'invalid_precondition',
      'expectedRevision must be a non-negative safe integer',
    );
  }
  const paths = instancePaths(request.instanceRoot);
  const gate = await PublishGate.open(
    paths.locksDir,
    request.lockOptions ?? {},
  );
  try {
    return await gate.withStateLock(async () => publishUnderLock(request));
  } finally {
    gate.release();
  }
}

function assertNoForeignJournals(
  instanceRoot: string,
  operationId: string,
  action: string,
): void {
  const pending = listPublishJournals(instanceRoot).filter(
    (journal) => journal.operationId !== operationId,
  );
  if (pending.length > 0) {
    throw new PublishConflictError(
      'recovery_required',
      `unresolved publish journal(s) ${pending
        .map((journal) => journal.operationId)
        .join(', ')} block ${action} until startup recovery reconciles them`,
    );
  }
}

async function publishUnderLock(
  request: PublishRequest,
): Promise<PublicationResult> {
  assertNoForeignJournals(
    request.instanceRoot,
    request.operationId,
    'this publish',
  );
  const now = request.now ?? new Date().toISOString();
  const paths = instancePaths(request.instanceRoot);
  const generationId = request.generation.generationId;
  const previousState = readStateV2(paths.currentStateFile);
  if (previousState === undefined) {
    throw new PublishConflictError(
      'state_missing',
      `authoritative state ${paths.currentStateFile} is missing; run an explicit setup before publishing`,
    );
  }
  if (previousState.revision !== request.expectedRevision) {
    throw new PublishConflictError(
      'revision_conflict',
      `expected revision ${String(request.expectedRevision)} but the authoritative state is at ${String(previousState.revision)}`,
    );
  }

  let manifest;
  try {
    manifest = verifyGeneration(request.instanceRoot, generationId);
  } catch (error) {
    throw new PublishConflictError(
      'generation_invalid',
      `generation ${generationId} is not publishable: ${messageOf(error)}`,
      { cause: error instanceof GenerationError ? error : undefined },
    );
  }
  if (manifest.configDigest !== request.generation.manifest.configDigest) {
    throw new PublishConflictError(
      'generation_invalid',
      `generation ${generationId} manifest/config digest mismatch`,
    );
  }

  const pointer = readManagedPointer(paths.runtimeCurrent);
  if (pointer.target !== request.expectedPointer) {
    throw new PublishConflictError(
      'live_pointer_changed',
      `runtime/current changed while the candidate was being prepared ` +
        `(expected ${JSON.stringify(request.expectedPointer)}, found ${JSON.stringify(pointer.target)}); ` +
        'this publish was refused instead of overwriting an unknown change',
    );
  }

  const fingerprint = fingerprintFromMapping(request.generation.candidate);
  const matchedFields = matchedFieldNames(fingerprint);
  const durabilityWarnings: string[] = [];
  const previousStateBytes = readFileSync(paths.currentStateFile);
  const coreRunning = await request.runtime.isCoreRunning();

  // Automatic refresh must never switch the pointer or restart the core.
  if (request.mode === 'automatic' && request.requiresRestart) {
    const computed = stateAfterPublish({
      state: previousState,
      profileId: request.generation.manifest.profileId,
      generationId,
      operationId: request.operationId,
      outcome: 'pending_restart',
      now,
      matchedFields,
    });
    const state =
      request.mutateState === undefined ? computed : request.mutateState(computed);
    const written = writeAtomicDetailed(
      paths.currentStateFile,
      stateText(state),
      { defaultMode: PRIVATE_FILE_MODE, ...(request.io === undefined ? {} : { io: request.io }) },
    );
    if (written.durabilityWarning !== null) {
      durabilityWarnings.push(written.durabilityWarning);
    }
    return successResult({
      outcome: 'pending_restart',
      previousState,
      state,
      generationId,
      switchConfirmed: false,
      matchedFields,
      restartRequired: true,
      durabilityWarnings,
    });
  }

  if (request.requiresRestart && coreRunning && request.allowRestart !== true) {
    return failureResult({
      outcome: 'failed_unchanged',
      code: 'restart_required',
      message:
        'this candidate changes TUN settings and needs a core restart; ' +
        're-run the operation with an explicit restart confirmation',
      previousState,
      generationId,
      restartRequired: true,
      matchedFields,
      durabilityWarnings,
      journal: null,
    });
  }

  const plannedServiceAction: PlannedServiceAction = coreRunning
    ? request.requiresRestart && request.allowRestart === true && request.runtime.restart !== undefined
      ? 'restart'
      : 'reload'
    : 'none';

  const baseJournal: PublishJournal = {
    schemaVersion: PUBLISH_JOURNAL_SCHEMA_VERSION,
    operationId: request.operationId,
    profileId: request.generation.manifest.profileId,
    generationId,
    previousGenerationId: previousState.activeGenerationId,
    previousPointer: pointer.target,
    previousRevision: previousState.revision,
    previousStatePresent: true,
    targetRevision: previousState.revision + 1,
    previousStateBackup: `${request.operationId}.state.bak`,
    phase: 'prepared',
    plannedServiceAction,
    createdAt: now,
  };

  await request.hooks?.beforeJournal?.();
  const journalWarning = writePublishJournal(
    request.instanceRoot,
    baseJournal,
    previousStateBytes,
    request.io,
  );
  if (journalWarning !== null) durabilityWarnings.push(journalWarning);

  // Step 3: core pre-check on the already-written generation. Nothing has been
  // committed, so a failure only removes the journal.
  if (request.skipCheck !== true) {
    try {
      await request.runtime.check(request.generation.configPath);
    } catch (error) {
      clearPublishJournal(request.instanceRoot, request.operationId);
      return failureResult({
        outcome: 'failed_unchanged',
        code: 'precheck_failed',
        message: `config pre-check failed: ${messageOf(error)}`,
        previousState,
        generationId,
        restartRequired: request.requiresRestart,
        matchedFields,
        durabilityWarnings,
        journal: null,
      });
    }
  }

  // Step 4: record the publishing phase, then switch the pointer.
  const publishingJournal: PublishJournal = { ...baseJournal, phase: 'publishing' };
  const phaseWarning = publishJournalPhase(
    request.instanceRoot,
    publishingJournal,
    request.io,
  );
  if (phaseWarning !== null) durabilityWarnings.push(phaseWarning);
  await request.hooks?.beforePointer?.();
  const pointerWarning = switchManagedPointer(
    request.instanceRoot,
    generationId,
  );
  if (pointerWarning !== null) durabilityWarnings.push(pointerWarning);
  await request.hooks?.afterPointer?.();

  // Step 5: runtime action. A stopped core confirms nothing; the generation
  // is only prepared for the next start.
  let switchConfirmed = false;
  if (coreRunning) {
    try {
      if (plannedServiceAction === 'restart') {
        if (request.runtime.restart === undefined) {
          throw new Error('restart adapter is not available');
        }
        await request.runtime.restart();
      } else {
        // Reload the managed pointer, never the generation path: the core only
        // accepts config paths inside its home directory (the runtime dir), and
        // the pointer switch above already made the pointer name the new
        // generation. Handing out `generations/<id>/config.yaml` is refused by
        // mihomo with "path is not subpath of home directory or SAFE_PATHS",
        // which used to leave every publish stuck in `failed_recovery_required`.
        await request.runtime.reload(managedPointerPath(request.instanceRoot));
      }
      const health = await request.runtime.health(fingerprint);
      switchConfirmed = health.apiHealthy && health.switchConfirmed;
      if (!health.apiHealthy) {
        throw new Error('runtime health check did not pass');
      }
    } catch (error) {
      const rollback = await rollbackRuntime(request, pointer.target);
      if (rollback.pointerRestored && rollback.runtimeReloadOk) {
        clearPublishJournal(request.instanceRoot, request.operationId);
      }
      const outcome: PublishOutcomeKind =
        rollback.pointerRestored && rollback.runtimeReloadOk
          ? 'failed_disk_restored_runtime_unknown'
          : 'failed_recovery_required';
      return failureResult({
        outcome,
        code:
          outcome === 'failed_recovery_required'
            ? 'recovery_required'
            : 'runtime_apply_failed',
        message: [messageOf(error), rollback.detail]
          .filter((part) => part !== null)
          .join('; '),
        previousState,
        generationId,
        restartRequired: request.requiresRestart,
        matchedFields,
        durabilityWarnings,
        journal: outcome === 'failed_recovery_required' ? publishingJournal : null,
      });
    }
  }

  const outcome: PublishOutcomeKind = !coreRunning
    ? 'saved_pending_start'
    : switchConfirmed
      ? 'applied_confirmed'
      : 'applied_unconfirmed';

  // Step 6: the authoritative state commit point.
  const computedState = stateAfterPublish({
    state: previousState,
    profileId: request.generation.manifest.profileId,
    generationId,
    operationId: request.operationId,
    outcome,
    now,
    matchedFields,
  });
  const nextState =
    request.mutateState === undefined
      ? computedState
      : request.mutateState(computedState);
  await request.hooks?.beforeStateCommit?.();
  let written;
  try {
    written = writeAtomicDetailed(paths.currentStateFile, stateText(nextState), {
      defaultMode: PRIVATE_FILE_MODE,
      ...(request.io === undefined ? {} : { io: request.io }),
    });
  } catch (error) {
    const rollback = await rollbackRuntime(request, pointer.target);
    if (rollback.pointerRestored && rollback.runtimeReloadOk) {
      clearPublishJournal(request.instanceRoot, request.operationId);
    }
    const failureOutcome: PublishOutcomeKind =
      rollback.pointerRestored && rollback.runtimeReloadOk
        ? 'failed_disk_restored_runtime_unknown'
        : 'failed_recovery_required';
    return failureResult({
      outcome: failureOutcome,
      code:
        failureOutcome === 'failed_recovery_required'
          ? 'recovery_required'
          : 'state_commit_failed',
      message: `state commit failed: ${messageOf(error)}${
        rollback.detail === null ? '' : `; ${rollback.detail}`
      }`,
      previousState,
      generationId,
      restartRequired: request.requiresRestart,
      matchedFields,
      durabilityWarnings,
      journal:
        failureOutcome === 'failed_recovery_required'
          ? publishingJournal
          : null,
    });
  }
  if (written.durabilityWarning !== null) {
    durabilityWarnings.push(written.durabilityWarning);
  }
  await request.hooks?.afterStateCommit?.();

  // Step 7: the state is authoritative; a journal update failure is a
  // durability warning, not a rollback trigger.
  try {
    publishJournalPhase(
      request.instanceRoot,
      { ...publishingJournal, phase: 'committed' },
      request.io,
    );
  } catch (error) {
    durabilityWarnings.push(
      `state committed but the journal could not be marked committed: ${messageOf(error)}`,
    );
  }
  await request.hooks?.beforeJournalClear?.();
  try {
    clearPublishJournal(request.instanceRoot, request.operationId);
  } catch (error) {
    durabilityWarnings.push(
      `state committed but the journal could not be cleared: ${messageOf(error)}`,
    );
  }

  return successResult({
    outcome,
    previousState,
    state: nextState,
    generationId,
    switchConfirmed,
    matchedFields,
    restartRequired: request.requiresRestart,
    durabilityWarnings,
  });
}

export interface SaveGenerationRequest {
  readonly instanceRoot: string;
  readonly profileId: string;
  readonly generationId: string;
  readonly operationId: string;
  readonly expectedRevision: number;
  readonly now?: string;
  readonly io?: AtomicIo;
  readonly lockOptions?: InstanceLockOptions;
  readonly mutateState?: (state: StateV2) => StateV2;
}

export interface SaveGenerationResult {
  readonly committed: true;
  readonly previousState: StateV2;
  readonly state: StateV2;
  readonly durabilityWarnings: readonly string[];
}

/**
 * Persist a prepared generation as saved, without applying it.
 *
 * Used for "已保存" (generation written, pointer untouched, core untouched).
 * The same publish gate protects the revision check and the atomic commit.
 */
export async function recordSavedGeneration(
  request: SaveGenerationRequest,
): Promise<SaveGenerationResult> {
  if (!isOperationId(request.operationId)) {
    throw new PublishConflictError(
      'invalid_precondition',
      `invalid operation ID ${JSON.stringify(request.operationId)}`,
    );
  }
  const paths = instancePaths(request.instanceRoot);
  const gate = await PublishGate.open(
    paths.locksDir,
    request.lockOptions ?? {},
  );
  try {
    return await gate.withStateLock(async () => {
      assertNoForeignJournals(
        request.instanceRoot,
        request.operationId,
        'saving a generation',
      );
      const previousState = readStateV2(paths.currentStateFile);
      if (previousState === undefined) {
        throw new PublishConflictError(
          'state_missing',
          `authoritative state ${paths.currentStateFile} is missing`,
        );
      }
      if (previousState.revision !== request.expectedRevision) {
        throw new PublishConflictError(
          'revision_conflict',
          `expected revision ${String(request.expectedRevision)} but the authoritative state is at ${String(previousState.revision)}`,
        );
      }
      try {
        verifyGeneration(request.instanceRoot, request.generationId);
      } catch (error) {
        throw new PublishConflictError(
          'generation_invalid',
          `generation ${request.generationId} cannot be saved: ${messageOf(error)}`,
          { cause: error },
        );
      }
      if (previousState.profiles[request.profileId] === undefined) {
        throw new PublishConflictError(
          'invalid_precondition',
          `profile ${request.profileId} is not present in the authoritative state`,
        );
      }
      const computed = stateWithSavedGeneration({
        state: previousState,
        profileId: request.profileId,
        generationId: request.generationId,
        operationId: request.operationId,
        now: request.now ?? new Date().toISOString(),
      });
      const state =
        request.mutateState === undefined
          ? computed
          : request.mutateState(computed);
      const written = writeAtomicDetailed(
        paths.currentStateFile,
        stateText(state),
        {
          defaultMode: PRIVATE_FILE_MODE,
          ...(request.io === undefined ? {} : { io: request.io }),
        },
      );
      return {
        committed: true as const,
        previousState,
        state,
        durabilityWarnings:
          written.durabilityWarning === null ? [] : [written.durabilityWarning],
      };
    });
  } finally {
    gate.release();
  }
}

/** Re-exported for callers that classify outcomes. */
export { isCommittedOutcome };

/** Path of the active journal for an operation (diagnostics/tests). */
export function publicationJournalPath(
  instanceRoot: string,
  operationId: string,
): string {
  return journalPath(instanceRoot, operationId);
}

/** Parse an authoritative state file for tests/adapters. */
export function readCommittedState(instanceRoot: string): StateV2 | undefined {
  const state = readStateV2(instancePaths(instanceRoot).currentStateFile);
  if (state === undefined) return undefined;
  try {
    return parseStateV2(state, 'state/current.json');
  } catch (error) {
    throw new StateV2Error(
      `Failed to re-read committed state: ${messageOf(error)}`,
      { cause: error },
    );
  }
}
