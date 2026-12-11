/**
 * In-daemon operation executor.
 *
 * Acceptance is persisted before a task starts; a client disconnect never
 * cancels accepted work. Explicit cancellation stops a preparation task via an
 * AbortSignal, while a task that has entered commit/recovery keeps finishing
 * and reports that state instead of pretending to have stopped.
 */

import type { JsonValue } from '../config/json.js';
import {
  OperationFailure,
  isTerminalOperationState,
  type OperationRecord,
  type OperationStage,
  type OperationStore,
} from '../operations/index.js';

/** Outcome a task reports; failures are thrown as errors. */
export interface OperationOutcome {
  readonly state: 'succeeded' | 'completed_unconfirmed' | 'recovery_required';
  readonly result?: JsonValue;
}

export type OperationPhase = 'preparing' | 'committing' | 'recovering';

export interface OperationTaskContext {
  readonly operationId: string;
  readonly signal: AbortSignal;
  readonly cancelled: () => boolean;
  readonly report: (stage: OperationStage) => Promise<void>;
  readonly enterCommitting: () => void;
  readonly enterRecovering: () => void;
  readonly phase: () => OperationPhase;
}

export type OperationTask = (
  context: OperationTaskContext,
) => Promise<OperationOutcome>;

export interface OperationSubmission {
  readonly operationId: string;
  readonly kind: string;
  readonly params: unknown;
  readonly expectedRevision: number | null;
  readonly subject?: string | null;
}

export interface OperationRunnerOptions {
  /** Pending queue bound; defaults to 64. */
  readonly maxQueue?: number;
  /** Concurrent preparation tasks; defaults to 2. */
  readonly concurrency?: number;
  /** Poll interval for wait/cancel; defaults to 25 ms. */
  readonly pollMs?: number;
}

export interface SubmitResult {
  readonly record: OperationRecord;
  /** `false` when the same ID+request was already accepted. */
  readonly accepted: boolean;
}

export interface CancelResult {
  readonly record: OperationRecord;
  readonly mode: 'cancelled' | 'finishing' | 'not_cancellable';
}

export class QueueFullError extends OperationFailure {
  constructor(message: string) {
    super('queue_full', message);
    this.name = 'QueueFullError';
  }
}

interface QueuedTask {
  readonly record: OperationRecord;
  readonly task: OperationTask;
  readonly context: TaskContext;
}

class TaskContext implements OperationTaskContext {
  readonly operationId: string;
  readonly signal: AbortSignal;
  private readonly controller = new AbortController();
  private readonly store: OperationStore;
  private cancelRequested = false;
  private currentPhase: OperationPhase = 'preparing';

  constructor(operationId: string, store: OperationStore) {
    this.operationId = operationId;
    this.store = store;
    this.signal = this.controller.signal;
  }

  cancelled(): boolean {
    return this.cancelRequested;
  }

  requestCancel(): void {
    this.cancelRequested = true;
    this.controller.abort();
  }

  phase(): OperationPhase {
    return this.currentPhase;
  }

  async report(stage: OperationStage): Promise<void> {
    try {
      await this.store.update(this.operationId, { state: 'running', stage });
    } catch {
      // A terminal record (cancel/interrupt) wins; reporting is best-effort.
    }
  }

  enterCommitting(): void {
    this.currentPhase = 'committing';
  }

  enterRecovering(): void {
    this.currentPhase = 'recovering';
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class OperationRunner {
  private readonly store: OperationStore;
  private readonly maxQueue: number;
  private readonly concurrency: number;
  private readonly pollMs: number;
  private readonly queue: QueuedTask[] = [];
  private readonly active = new Map<string, TaskContext>();
  private stopped = false;

  constructor(store: OperationStore, options: OperationRunnerOptions = {}) {
    this.store = store;
    this.maxQueue = options.maxQueue ?? 64;
    this.concurrency = options.concurrency ?? 2;
    this.pollMs = options.pollMs ?? 25;
  }

  get pending(): number {
    return this.queue.length;
  }

  get running(): number {
    return this.active.size;
  }

  /**
   * Accept and enqueue a task.
   *
   * A replay (same ID + same request digest) returns the original record and is
   * not executed again. Capacity is checked before acceptance so a full queue
   * never creates a durable record.
   */
  async submit(
    submission: OperationSubmission,
    task: OperationTask,
  ): Promise<SubmitResult> {
    if (this.stopped) {
      throw new OperationFailure(
        'invalid_transition',
        'the daemon is shutting down; no new operations are accepted',
      );
    }
    if (this.queue.length >= this.maxQueue) {
      throw new QueueFullError(
        `operation queue is full (${String(this.maxQueue)} pending); retry after running work finishes`,
      );
    }
    const accepted = await this.store.accept({
      operationId: submission.operationId,
      kind: submission.kind,
      params: submission.params,
      expectedRevision: submission.expectedRevision,
      subject: submission.subject ?? null,
    });
    if (accepted.kind === 'existing') {
      return { record: accepted.record, accepted: false };
    }
    const context = new TaskContext(submission.operationId, this.store);
    this.queue.push({ record: accepted.record, task, context });
    this.pump();
    return { record: accepted.record, accepted: true };
  }

  private pump(): void {
    while (
      !this.stopped &&
      this.active.size < this.concurrency &&
      this.queue.length > 0
    ) {
      const next = this.queue.shift();
      if (next === undefined) return;
      this.active.set(next.record.operationId, next.context);
      void this.execute(next);
    }
  }

  private async execute(entry: QueuedTask): Promise<void> {
    const { operationId } = entry.record;
    try {
      await this.store.update(operationId, { state: 'running' });
    } catch {
      this.active.delete(operationId);
      this.pump();
      return;
    }
    try {
      const outcome = await entry.task(entry.context);
      if (
        entry.context.cancelled() &&
        entry.context.phase() === 'preparing'
      ) {
        await this.store.cancel(operationId).catch(() => {});
        return;
      }
      if (outcome.state === 'succeeded') {
        await this.store.finish(operationId, 'succeeded', outcome.result ?? null);
      } else if (outcome.state === 'completed_unconfirmed') {
        await this.store.finish(
          operationId,
          'completed_unconfirmed',
          outcome.result ?? null,
        );
      } else {
        await this.store
          .update(operationId, {
            state: 'recovery_required',
            stage: null,
            result: outcome.result ?? null,
          })
          .catch(() => {});
      }
    } catch (error) {
      if (
        entry.context.cancelled() &&
        entry.context.phase() === 'preparing'
      ) {
        await this.store.cancel(operationId).catch(() => {});
      } else if (error instanceof OperationFailure) {
        await this.store
          .fail(operationId, {
            code: error.code,
            message: messageOf(error).slice(0, 2048),
          })
          .catch(() => {});
      } else {
        await this.store
          .fail(operationId, {
            code: 'operation_failed',
            message: messageOf(error).slice(0, 2048),
          })
          .catch(() => {});
      }
    } finally {
      this.active.delete(operationId);
      this.pump();
    }
  }

  /** Query an operation; `undefined` when the ID is not in the current epoch. */
  async get(operationId: string): Promise<OperationRecord | undefined> {
    const result = await this.store.query(operationId);
    return result.kind === 'found' ? result.record : undefined;
  }

  /** Poll until terminal or timeout; never re-executes the operation. */
  async wait(
    operationId: string,
    timeoutMs: number,
  ): Promise<{ record: OperationRecord; timedOut: boolean }> {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    for (;;) {
      const result = await this.store.query(operationId);
      if (result.kind !== 'found') {
        throw new OperationFailure(
          result.kind === 'outcome_unknown' ? 'outcome_unknown' : 'operation_not_found',
          result.kind === 'outcome_unknown'
            ? `operation ${operationId} belongs to a retired epoch and has no record`
            : `operation ${operationId} is not known in this instance`,
        );
      }
      if (isTerminalOperationState(result.record.state)) {
        return { record: result.record, timedOut: false };
      }
      if (Date.now() >= deadline) {
        return { record: result.record, timedOut: true };
      }
      await new Promise((resolve) => setTimeout(resolve, this.pollMs));
    }
  }

  /**
   * Explicit cancellation.
   *
   * Preparing work is aborted; committing/recovering work returns the current
   * (finishing) record. Queued work is cancelled immediately.
   */
  async cancel(operationId: string): Promise<CancelResult> {
    const found = await this.store.query(operationId);
    if (found.kind !== 'found') {
      throw new OperationFailure(
        found.kind === 'outcome_unknown' ? 'outcome_unknown' : 'operation_not_found',
        `operation ${operationId} is not known in this instance`,
      );
    }
    if (isTerminalOperationState(found.record.state)) {
      return { record: found.record, mode: 'not_cancellable' };
    }
    const index = this.queue.findIndex(
      (entry) => entry.record.operationId === operationId,
    );
    if (index !== -1) {
      this.queue.splice(index, 1);
      const record = await this.store.cancel(operationId);
      return { record, mode: 'cancelled' };
    }
    const context = this.active.get(operationId);
    if (context === undefined) {
      return { record: found.record, mode: 'finishing' };
    }
    if (context.phase() !== 'preparing') {
      return { record: found.record, mode: 'finishing' };
    }
    context.requestCancel();
    const waited = await this.wait(operationId, 5_000).catch(() => undefined);
    if (waited === undefined) {
      return { record: found.record, mode: 'finishing' };
    }
    return {
      record: waited.record,
      mode: waited.record.state === 'cancelled' ? 'cancelled' : 'finishing',
    };
  }

  /**
   * Graceful shutdown: queued work is interrupted, preparing work is aborted,
   * and committing/recovering work is allowed to finish.
   */
  async stop(timeoutMs = 30_000): Promise<void> {
    this.stopped = true;
    for (const entry of this.queue.splice(0)) {
      await this.store.interrupt(entry.record.operationId).catch(() => {});
      entry.context.requestCancel();
    }
    for (const context of this.active.values()) {
      if (context.phase() === 'preparing') context.requestCancel();
    }
    const deadline = Date.now() + timeoutMs;
    while (this.active.size > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, this.pollMs));
    }
  }
}
