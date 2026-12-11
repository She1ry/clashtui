/**
 * Startup recovery and the mutation gate (design §6, task 2.5).
 *
 * Reconciliation is read-mostly: it never downloads, runs a script, restarts
 * the core or guesses a success. The authoritative state decides whether a
 * publish committed; a journal only supplies the previous pointer/target.
 *
 *   state.lastCommittedOperationId == journal.operationId → committed
 *   phase "prepared" and pointer unchanged              → interrupted
 *   phase "publishing" and pointer changed              → restore old pointer
 *   anything unprovable                                → recovery_required
 *
 * `recovery_required` blocks all further business writes until an operator
 * resolves the material; the proxy keeps running and read-only queries work.
 */

import { readFileSync } from 'node:fs';

import { writeAtomicDetailed, type AtomicIo } from '../config/atomic.js';
import {
  PRIVATE_FILE_MODE,
  instancePaths,
} from '../config/instance.js';
import {
  PublishGate,
  type InstanceLockOptions,
} from '../config/publish-lock.js';
import { readStateV2, serializeStateV2, type StateV2 } from '../config/state-v2.js';
import {
  isTerminalOperationState,
  type OperationRecord,
  type OperationStore,
} from '../operations/index.js';
import {
  clearPublishJournal,
  listPublishJournals,
  stateWithRecoveryRequired,
  type PublishJournal,
} from './journal.js';
import {
  assertManagedPointerTarget,
  managedPointerPath,
  readManagedPointer,
  restoreManagedPointer,
  type PublishRuntime,
} from './publish.js';

/** Mutation blocked by an unresolved publish journal / recovery state. */
export class RecoveryRequiredError extends Error {
  readonly code = 'recovery_required' as const;

  constructor(message: string) {
    super(message);
    this.name = 'RecoveryRequiredError';
  }
}

/** In-process gate consulted before every business mutation. */
export class MutationGate {
  private reason: string | null = null;

  get blocked(): boolean {
    return this.reason !== null;
  }

  get blockReason(): string | null {
    return this.reason;
  }

  block(reason: string): void {
    if (reason.trim() === '') {
      throw new Error('recovery block reason must not be empty');
    }
    this.reason = reason;
  }

  clear(): void {
    this.reason = null;
  }

  assertWritable(): void {
    if (this.reason !== null) {
      throw new RecoveryRequiredError(this.reason);
    }
  }
}

export type ReconciliationDisposition =
  | 'committed'
  | 'interrupted'
  | 'restored'
  | 'recovery_required';

export interface JournalReconciliation {
  readonly journal: PublishJournal;
  readonly disposition: ReconciliationDisposition;
  readonly message: string;
  readonly state: StateV2 | null;
  readonly operation: OperationRecord | null;
}

export interface ReconcileJournalsOptions {
  /** Only reload/isCoreRunning are used; no check, restart or script. */
  readonly runtime?: Pick<PublishRuntime, 'reload' | 'isCoreRunning'>;
  readonly operationStore?: OperationStore;
  readonly now?: string;
  readonly io?: AtomicIo;
  readonly lockOptions?: InstanceLockOptions;
}

export interface ReconcileJournalsResult {
  readonly clean: boolean;
  readonly reconciliations: readonly JournalReconciliation[];
  readonly state: StateV2 | null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function nowIso(options: ReconcileJournalsOptions): string {
  return options.now ?? new Date().toISOString();
}

async function markRecoveryRequired(
  instanceRoot: string,
  journal: PublishJournal,
  state: StateV2,
  reason: string,
  options: ReconcileJournalsOptions,
): Promise<StateV2 | null> {
  try {
    const next = stateWithRecoveryRequired({
      state,
      profileId: journal.profileId,
      generationId: journal.generationId,
      reason,
      now: nowIso(options),
    });
    writeAtomicDetailed(
      instancePaths(instanceRoot).currentStateFile,
      serializeStateV2(next),
      {
        defaultMode: PRIVATE_FILE_MODE,
        ...(options.io === undefined ? {} : { io: options.io }),
      },
    );
    return next;
  } catch {
    // The journal remains; a later reconciliation can retry the mark.
    return null;
  }
}

async function markOperation(
  store: OperationStore | undefined,
  operationId: string,
  action: 'interrupt' | 'commit',
  state: StateV2 | null,
  profileId: string,
): Promise<OperationRecord | null> {
  if (store === undefined) return null;
  try {
    if (action === 'commit' && state !== null) {
      return await store.recoverFromCommit({
        operationId,
        state,
        profileId,
      });
    }
    const existing = await store.query(operationId);
    if (existing.kind !== 'found') return null;
    if (isTerminalOperationState(existing.record.state)) return existing.record;
    return await store.interrupt(operationId);
  } catch {
    // A missing/corrupt operation record must not block pointer restoration.
    return null;
  }
}

async function reconcileOne(
  instanceRoot: string,
  journal: PublishJournal,
  options: ReconcileJournalsOptions,
): Promise<JournalReconciliation> {
  const state = readStateV2(instancePaths(instanceRoot).currentStateFile);
  if (state === undefined) {
    return {
      journal,
      disposition: 'recovery_required',
      message:
        'authoritative state is missing; cannot decide whether the publish committed',
      state: null,
      operation: null,
    };
  }

  // The state is authoritative: an operation ID recorded as committed wins
  // over any journal phase, including "publishing" after a crash at the
  // result-save boundary.
  if (state.lastCommittedOperationId === journal.operationId) {
    const operation = await markOperation(
      options.operationStore,
      journal.operationId,
      'commit',
      state,
      journal.profileId,
    );
    clearPublishJournal(instanceRoot, journal.operationId);
    return {
      journal,
      disposition: 'committed',
      message:
        'the authoritative state records this operation as committed; its result was rebuilt without re-running any work',
      state,
      operation,
    };
  }

  if (journal.phase === 'prepared') {
    const pointer = readManagedPointer(instancePaths(instanceRoot).runtimeCurrent);
    if (pointer.target !== journal.previousPointer) {
      const message =
        `journal is still "prepared" but the runtime pointer is ${JSON.stringify(pointer.target)} ` +
        `instead of ${JSON.stringify(journal.previousPointer)}; another writer moved it, refusing to guess`;
      const marked = await markRecoveryRequired(
        instanceRoot,
        journal,
        state,
        message,
        options,
      );
      return {
        journal,
        disposition: 'recovery_required',
        message,
        state: marked,
        operation: null,
      };
    }
    clearPublishJournal(instanceRoot, journal.operationId);
    const operation = await markOperation(
      options.operationStore,
      journal.operationId,
      'interrupt',
      state,
      journal.profileId,
    );
    return {
      journal,
      disposition: 'interrupted',
      message:
        'the publish never reached the pointer switch; the preparation is marked interrupted and was not replayed',
      state,
      operation,
    };
  }

  if (journal.phase === 'committed') {
    const message =
      'the journal says "committed" but the authoritative state does not record this operation; refusing to trust the journal';
    const marked = await markRecoveryRequired(
      instanceRoot,
      journal,
      state,
      message,
      options,
    );
    return {
      journal,
      disposition: 'recovery_required',
      message,
      state: marked,
      operation: null,
    };
  }

  // phase === 'publishing' and the state was not committed. If the pointer
  // never moved, nothing was published: the preparation is interrupted. Only a
  // moved pointer needs restoring.
  const currentPointer = readManagedPointer(
    instancePaths(instanceRoot).runtimeCurrent,
  );
  if (currentPointer.target === journal.previousPointer) {
    clearPublishJournal(instanceRoot, journal.operationId);
    const operation = await markOperation(
      options.operationStore,
      journal.operationId,
      'interrupt',
      state,
      journal.profileId,
    );
    return {
      journal,
      disposition: 'interrupted',
      message:
        'the runtime pointer never switched; the preparation is marked interrupted and was not replayed',
      state,
      operation,
    };
  }

  let pointerRestored = false;
  try {
    if (journal.previousPointer !== null) {
      assertManagedPointerTarget(instanceRoot, journal.previousPointer);
    }
    restoreManagedPointer(instanceRoot, journal.previousPointer);
    pointerRestored = true;
  } catch (error) {
    const message = `failed to restore the previous runtime pointer: ${messageOf(error)}`;
    const marked = await markRecoveryRequired(
      instanceRoot,
      journal,
      state,
      message,
      options,
    );
    return {
      journal,
      disposition: 'recovery_required',
      message,
      state: marked,
      operation: null,
    };
  }

  let runtimeNote = '';
  if (options.runtime !== undefined && journal.previousPointer !== null) {
    try {
      if (await options.runtime.isCoreRunning()) {
        // Same rule as the publisher: validate the restored target, then reload
        // the pointer, because the core refuses paths outside its home dir.
        assertManagedPointerTarget(instanceRoot, journal.previousPointer);
        await options.runtime.reload(managedPointerPath(instanceRoot));
      }
    } catch (error) {
      runtimeNote = `; the old config was restored on disk but reloading it failed (${messageOf(error)}), so runtime state is unconfirmed`;
    }
  }

  clearPublishJournal(instanceRoot, journal.operationId);
  const operation = await markOperation(
    options.operationStore,
    journal.operationId,
    'interrupt',
    state,
    journal.profileId,
  );
  return {
    journal,
    disposition: pointerRestored ? 'restored' : 'recovery_required',
    message: `previous runtime pointer restored${runtimeNote}; the operation is marked interrupted and was not replayed`,
    state,
    operation,
  };
}

/** Reconcile every journal under the publish/state locks. */
export async function reconcileJournals(
  instanceRoot: string,
  options: ReconcileJournalsOptions = {},
): Promise<ReconcileJournalsResult> {
  const journals = listPublishJournals(instanceRoot);
  const state = readStateV2(instancePaths(instanceRoot).currentStateFile) ?? null;
  if (journals.length === 0) {
    return { clean: true, reconciliations: [], state };
  }
  const paths = instancePaths(instanceRoot);
  const gate = await PublishGate.open(paths.locksDir, options.lockOptions ?? {});
  try {
    return await gate.withStateLock(async () => {
      const reconciliations: JournalReconciliation[] = [];
      // Re-list under the lock: a crashed writer may have added one.
      for (const journal of listPublishJournals(instanceRoot)) {
        reconciliations.push(
          await reconcileOne(instanceRoot, journal, options),
        );
      }
      return {
        clean: reconciliations.every(
          (entry) => entry.disposition !== 'recovery_required',
        ),
        reconciliations,
        state: readStateV2(paths.currentStateFile) ?? null,
      };
    });
  } finally {
    gate.release();
  }
}

export interface OperationRecoveryResult {
  readonly operationId: string;
  readonly action: 'rebuilt_from_commit' | 'interrupted';
}

export interface StartupRecoveryResult {
  readonly clean: boolean;
  readonly gate: MutationGate;
  readonly journals: readonly JournalReconciliation[];
  readonly operations: readonly OperationRecoveryResult[];
}

/**
 * Full startup recovery.
 *
 * The caller must hold the daemon singleton lock, so no other daemon can be
 * running work that this would interrupt.
 */
export async function recoverOnStartup(
  instanceRoot: string,
  options: ReconcileJournalsOptions = {},
): Promise<StartupRecoveryResult> {
  const journals = await reconcileJournals(instanceRoot, options);
  const gate = new MutationGate();
  const blocked = journals.reconciliations.find(
    (entry) => entry.disposition === 'recovery_required',
  );
  if (blocked !== undefined) {
    gate.block(
      `unresolved publish journal ${blocked.journal.operationId}: ${blocked.message}`,
    );
  }

  const operations: OperationRecoveryResult[] = [];
  const state = readStateV2(instancePaths(instanceRoot).currentStateFile);
  if (options.operationStore !== undefined) {
    const store = options.operationStore;
    let page;
    try {
      page = await store.list({ limit: 200 });
    } catch {
      page = { operations: [], nextCursor: null, total: 0 };
    }
    for (const record of page.operations) {
      if (isTerminalOperationState(record.state)) continue;
      if (
        state !== undefined &&
        state.lastCommittedOperationId === record.operationId
      ) {
        try {
          await store.recoverFromCommit({
            operationId: record.operationId,
            state,
            ...(record.subject === null ? {} : { profileId: record.subject }),
          });
          operations.push({
            operationId: record.operationId,
            action: 'rebuilt_from_commit',
          });
        } catch {
          operations.push({
            operationId: record.operationId,
            action: 'interrupted',
          });
          await store.interrupt(record.operationId).catch(() => {});
        }
      } else {
        await store.interrupt(record.operationId).catch(() => {});
        operations.push({ operationId: record.operationId, action: 'interrupted' });
      }
    }
  }

  return {
    clean: journals.clean && !gate.blocked,
    gate,
    journals: journals.reconciliations,
    operations,
  };
}

/**
 * Refuse a new business write while any journal from another operation is
 * unresolved. The operation's own journal (a retry after a crash) is ignored:
 * reconciliation decides its fate first.
 */
export function assertNoUnresolvedJournals(
  instanceRoot: string,
  exceptOperationId?: string,
): void {
  const pending = listPublishJournals(instanceRoot).filter(
    (journal) => journal.operationId !== exceptOperationId,
  );
  if (pending.length > 0) {
    throw new RecoveryRequiredError(
      `unresolved publish journal(s) ${pending
        .map((journal) => journal.operationId)
        .join(', ')}; run startup recovery before another business write`,
    );
  }
}

/** Read the previous-state backup for diagnostics (never re-applied). */
export function journalBackupBytes(
  instanceRoot: string,
  journal: PublishJournal,
): Buffer {
  const path = instancePaths(instanceRoot).transactionsDir;
  return readFileSync(`${path}/${journal.previousStateBackup}`);
}
