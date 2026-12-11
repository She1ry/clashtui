/**
 * Bounded, persistent operation store below `<instance>/operations/`.
 *
 * Layout:
 *   operations/epoch.json        current ID epoch + bounded retired history
 *   operations/<operation-id>.json  one record per accepted operation
 *   operations/operations.lock   flock serializing accept/update/prune
 *
 * Guarantees:
 *  - an operation is persisted (state `queued`) before `accept()` returns;
 *  - the same ID with the same request digest returns the original record;
 *    the same ID with a different digest is refused (`operation_conflict`);
 *  - an ID whose epoch is retired but has no record yields `outcome_unknown`
 *    and is never accepted as new work;
 *  - pending records are never pruned; terminal records are bounded by count
 *    and total bytes;
 *  - a terminal result lost after the authoritative state committed can be
 *    rebuilt from the commit evidence without re-running the operation.
 */

import { randomBytes as nodeRandomBytes } from 'node:crypto';
import {
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
} from 'node:fs';

import { writeAtomicDetailed, type AtomicIo } from '../config/atomic.js';
import {
  isOperationId,
  newOperationEpoch,
  type RandomBytes,
} from '../config/ids.js';
import {
  PRIVATE_FILE_MODE,
  ensurePrivateDir,
  instancePaths,
  resolveWithin,
} from '../config/instance.js';
import {
  expectJsonValue,
  expectLiteral,
  expectObject,
  expectString,
  type JsonValue,
} from '../config/json.js';
import { acquireAdvisoryLock, type HeldAdvisoryLock } from '../config/lock.js';
import { parseStateV2, type ApplyState, type StateV2 } from '../config/state-v2.js';
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_RECORDS,
  DEFAULT_MAX_RETIRED_EPOCHS,
  EPOCH_SCHEMA_VERSION,
  MAX_RESULT_BYTES,
  OPERATION_RECORD_SCHEMA_VERSION,
  OPERATION_STAGES,
  OPERATION_STATES,
  OperationFailure,
  isTerminalOperationState,
  operationEpochOf,
  operationRequestDigest,
  parseEpochState,
  parseOperationRecord,
  serializeEpochState,
  serializeOperationRecord,
  type AcceptOperationResult,
  type EpochState,
  type ListOperationsOptions,
  type ListOperationsResult,
  type OperationPatch,
  type OperationQueryResult,
  type OperationRecord,
  type OperationState,
} from './types.js';

export interface OperationStoreOptions {
  /** Filesystem seam; only affects record/epoch writes. */
  readonly io?: AtomicIo;
  readonly now?: () => Date;
  readonly random?: RandomBytes;
  readonly lockUtility?: string;
  readonly timeoutMs?: number;
  /** Completed records kept; defaults to 1000 (design §11). */
  readonly maxRecords?: number;
  /** Total record bytes kept (best-effort over the directory); 10 MiB. */
  readonly maxBytes?: number;
  /** Retired epochs kept for `outcome_unknown` decisions; 64. */
  readonly maxRetiredEpochs?: number;
}

export interface AcceptOperationRequest {
  readonly operationId: string;
  readonly kind: string;
  /** Raw request parameters; only their digest is persisted. */
  readonly params: unknown;
  readonly expectedRevision: number | null;
  readonly subject?: string | null;
  readonly retryOf?: string | null;
}

export interface PruneOperationsResult {
  readonly removed: readonly string[];
  readonly kept: number;
  readonly bytes: number;
  readonly retiredEpochs: number;
}

/** Evidence used to rebuild a lost terminal result from committed state. */
export interface CommittedOperationEvidence {
  readonly operationId: string;
  readonly state: StateV2;
  /** Profile the operation applied to; defaults to the active profile. */
  readonly profileId?: string | null;
}

/** Paths owned by the store. */
export interface OperationStorePaths {
  readonly dir: string;
  readonly epochFile: string;
  readonly lockFile: string;
}

export function operationStorePaths(instanceRoot: string): OperationStorePaths {
  const dir = instancePaths(instanceRoot).operationsDir;
  return {
    dir,
    epochFile: resolveWithin(dir, 'epoch.json'),
    lockFile: resolveWithin(dir, 'operations.lock'),
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function recordFileName(operationId: string): string {
  return `${operationId}.json`;
}

function applyStateToOperationState(apply: ApplyState): {
  readonly state: OperationState;
  readonly finishedAt: string | null;
} {
  switch (apply.kind) {
    case 'applied':
      return { state: 'succeeded', finishedAt: apply.appliedAt };
    case 'unconfirmed':
      return { state: 'completed_unconfirmed', finishedAt: apply.appliedAt };
    case 'saved_pending_start':
    case 'pending_restart':
      return { state: 'succeeded', finishedAt: apply.savedAt };
    case 'saved':
      return { state: 'succeeded', finishedAt: null };
    case 'recovery_required':
      return { state: 'recovery_required', finishedAt: null };
  }
}

export class OperationStore {
  private readonly paths: OperationStorePaths;
  private readonly options: OperationStoreOptions;
  private readonly io: AtomicIo | undefined;
  private readonly now: () => Date;
  private readonly random: RandomBytes;
  private readonly maxRecords: number;
  private readonly maxBytes: number;
  private readonly maxRetiredEpochs: number;

  constructor(instanceRoot: string, options: OperationStoreOptions = {}) {
    this.paths = operationStorePaths(instanceRoot);
    this.options = options;
    this.io = options.io;
    this.now = options.now ?? (() => new Date());
    this.random = options.random ?? nodeRandomBytes;
    this.maxRecords = options.maxRecords ?? DEFAULT_MAX_RECORDS;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.maxRetiredEpochs = options.maxRetiredEpochs ?? DEFAULT_MAX_RETIRED_EPOCHS;
  }

  get directory(): string {
    return this.paths.dir;
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private recordPath(operationId: string): string {
    operationEpochOf(operationId);
    return resolveWithin(this.paths.dir, recordFileName(operationId));
  }

  private async withLock<T>(action: () => Promise<T> | T): Promise<T> {
    ensurePrivateDir(this.paths.dir);
    let lock: HeldAdvisoryLock;
    try {
      lock = await acquireAdvisoryLock(this.paths.lockFile, {
        errorPrefix: 'operations lock',
        ...(this.options.timeoutMs === undefined
          ? {}
          : { timeoutMs: this.options.timeoutMs }),
        ...(this.options.lockUtility === undefined
          ? {}
          : { lockUtility: this.options.lockUtility }),
        timeoutMessage: (path) =>
          `timed out waiting for the operations lock ${path}. Another process is updating the operation log.`,
      });
    } catch (error) {
      throw new OperationFailure(
        'storage_failed',
        `Failed to lock the operation store: ${messageOf(error)}`,
      );
    }
    try {
      return await action();
    } finally {
      lock.release();
    }
  }

  private readEpoch(): EpochState | undefined {
    let text: string;
    try {
      text = readFileSync(this.paths.epochFile, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw new OperationFailure(
        'storage_failed',
        `Failed to read epoch file ${this.paths.epochFile}: ${messageOf(error)}`,
      );
    }
    try {
      return parseEpochState(JSON.parse(text), this.paths.epochFile);
    } catch (error) {
      throw new OperationFailure(
        'storage_corrupt',
        `Corrupt epoch file ${this.paths.epochFile}: ${messageOf(error)}`,
      );
    }
  }

  private writeEpoch(state: EpochState): void {
    writeAtomicDetailed(this.paths.epochFile, serializeEpochState(state), {
      defaultMode: PRIVATE_FILE_MODE,
      ...(this.io === undefined ? {} : { io: this.io }),
    });
  }

  /** Read the epoch registry without creating anything. */
  epoch(): EpochState | undefined {
    return this.readEpoch();
  }

  /** Create the epoch registry on first use (mutating). */
  async ensureEpoch(): Promise<EpochState> {
    return this.withLock(() => this.ensureEpochLocked());
  }

  private ensureEpochLocked(): EpochState {
    const existing = this.readEpoch();
    if (existing !== undefined) return existing;
    const created: EpochState = {
      schemaVersion: EPOCH_SCHEMA_VERSION,
      epoch: newOperationEpoch(this.random),
      retired: [],
      rotatedAt: this.nowIso(),
    };
    this.writeEpoch(created);
    return created;
  }

  /**
   * Rotate the ID epoch and remember the previous one (bounded).
   *
   * Called on daemon start and during pruning. Retired epochs are what lets a
   * client with a stale ID get `outcome_unknown` instead of a fresh operation.
   */
  async rotateEpoch(): Promise<EpochState> {
    return this.withLock(() => this.rotateEpochLocked());
  }

  private rotateEpochLocked(): EpochState {
    const previous = this.ensureEpochLocked();
    const retired = [previous.epoch, ...previous.retired].slice(
      0,
      this.maxRetiredEpochs,
    );
    const rotated: EpochState = {
      schemaVersion: EPOCH_SCHEMA_VERSION,
      epoch: newOperationEpoch(this.random),
      retired,
      rotatedAt: this.nowIso(),
    };
    // Extremely unlikely but possible: the random epoch collides with a
    // retired one. Rotate again rather than persisting an ambiguous registry.
    if (retired.includes(rotated.epoch)) return this.rotateEpochLocked();
    this.writeEpoch(rotated);
    return rotated;
  }

  private readRecord(operationId: string): OperationRecord | undefined {
    const path = this.recordPath(operationId);
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw new OperationFailure(
        'storage_failed',
        `Failed to read operation ${operationId}: ${messageOf(error)}`,
      );
    }
    try {
      return parseOperationRecord(JSON.parse(text), path);
    } catch (error) {
      throw new OperationFailure(
        'storage_corrupt',
        `Corrupt operation record ${path}: ${messageOf(error)}`,
      );
    }
  }

  private persistRecord(record: OperationRecord): void {
    writeAtomicDetailed(
      this.recordPath(record.operationId),
      serializeOperationRecord(record),
      {
        defaultMode: PRIVATE_FILE_MODE,
        ...(this.io === undefined ? {} : { io: this.io }),
      },
    );
  }

  private listRecords(): OperationRecord[] {
    let names: string[];
    try {
      names = readdirSync(this.paths.dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new OperationFailure(
        'storage_failed',
        `Failed to list ${this.paths.dir}: ${messageOf(error)}`,
      );
    }
    const records: OperationRecord[] = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const operationId = name.slice(0, -'.json'.length);
      if (!isOperationId(operationId)) continue;
      const record = this.readRecord(operationId);
      if (record !== undefined) records.push(record);
    }
    return records;
  }

  /**
   * Persist an acceptance before returning.
   *
   * Idempotent for the same ID + request digest; a different request for a
   * known ID is refused. A retired epoch without a record is never accepted.
   */
  async accept(request: AcceptOperationRequest): Promise<AcceptOperationResult> {
    const parsed = operationEpochOf(request.operationId);
    const subject = request.subject ?? null;
    const retryOf = request.retryOf ?? null;
    if (retryOf !== null && !isOperationId(retryOf)) {
      throw new OperationFailure(
        'invalid_operation_id',
        `retryOf must be an operation ID, got ${JSON.stringify(retryOf)}`,
      );
    }
    const digest = operationRequestDigest({
      kind: request.kind,
      params: request.params,
      expectedRevision: request.expectedRevision,
      subject,
    });
    return this.withLock(() => {
      const epochs = this.ensureEpochLocked();
      const existing = this.readRecord(request.operationId);
      if (existing !== undefined) {
        if (existing.requestDigest !== digest) {
          throw new OperationFailure(
            'operation_conflict',
            `operation ${request.operationId} was accepted with a different request; ` +
              'start a new operation ID for the new request',
          );
        }
        return { kind: 'existing', record: existing };
      }
      if (parsed.epoch !== epochs.epoch) {
        if (epochs.retired.includes(parsed.epoch)) {
          throw new OperationFailure(
            'outcome_unknown',
            `operation ${request.operationId} belongs to a retired epoch and has no record; ` +
              'its outcome is unknown and it will not be executed again',
          );
        }
        throw new OperationFailure(
          'epoch_mismatch',
          `operation ${request.operationId} carries epoch ${parsed.epoch}, which is neither current nor retired`,
        );
      }
      const now = this.nowIso();
      const record: OperationRecord = {
        schemaVersion: OPERATION_RECORD_SCHEMA_VERSION,
        operationId: request.operationId,
        epoch: parsed.epoch,
        requestDigest: digest,
        kind: request.kind,
        subject,
        state: 'queued',
        stage: null,
        acceptedAt: now,
        updatedAt: now,
        finishedAt: null,
        result: null,
        error: null,
        retryOf,
      };
      this.persistRecord(record);
      return { kind: 'accepted', record };
    });
  }

  /** Query by ID; never re-executes and never creates a record. */
  async query(operationId: string): Promise<OperationQueryResult> {
    const parsed = operationEpochOf(operationId);
    const record = this.readRecord(operationId);
    if (record !== undefined) return { kind: 'found', record };
    const epochs = this.readEpoch();
    if (epochs !== undefined && parsed.epoch !== epochs.epoch) {
      if (epochs.retired.includes(parsed.epoch)) {
        return { kind: 'outcome_unknown', operationId, epoch: parsed.epoch };
      }
    }
    return { kind: 'not_found', operationId };
  }

  /** Advance a pending operation; terminal records are immutable. */
  async update(operationId: string, patch: OperationPatch): Promise<OperationRecord> {
    const parsedPatch = parseOperationPatch(patch);
    return this.withLock(() => {
      const record = this.readRecord(operationId);
      if (record === undefined) {
        throw new OperationFailure(
          'operation_not_found',
          `operation ${operationId} is not in this instance's log`,
        );
      }
      if (isTerminalOperationState(record.state)) {
        throw new OperationFailure(
          'invalid_transition',
          `operation ${operationId} already finished as ${record.state}; terminal results are immutable`,
        );
      }
      const now = this.nowIso();
      const nextState = parsedPatch.state ?? record.state;
      const terminal = isTerminalOperationState(nextState);
      let stage = parsedPatch.hasStage ? parsedPatch.stage : record.stage;
      if (terminal) {
        if (parsedPatch.hasStage && parsedPatch.stage !== null) {
          throw new OperationFailure(
            'invalid_transition',
            'a terminal state cannot carry a progress stage',
          );
        }
        stage = null;
      } else if (stage !== null && nextState !== 'running') {
        throw new OperationFailure(
          'invalid_transition',
          `stage ${stage} requires state "running", not ${nextState}`,
        );
      }
      const updated: OperationRecord = {
        ...record,
        state: nextState,
        stage,
        updatedAt: now,
        finishedAt: terminal ? (record.finishedAt ?? now) : null,
        result: parsedPatch.hasResult ? parsedPatch.result : record.result,
        error: parsedPatch.hasError ? parsedPatch.error : record.error,
      };
      this.persistRecord(updated);
      return updated;
    });
  }

  /** Mark a pending operation succeeded (or committed but unconfirmed). */
  async finish(
    operationId: string,
    state: 'succeeded' | 'completed_unconfirmed',
    result: JsonValue | null = null,
  ): Promise<OperationRecord> {
    return this.update(operationId, { state, stage: null, result });
  }

  /** Mark a pending operation failed with a bounded error detail. */
  async fail(
    operationId: string,
    error: { readonly code: string; readonly message: string },
  ): Promise<OperationRecord> {
    return this.update(operationId, { state: 'failed', stage: null, error });
  }

  /** Explicit cancellation; only pending operations can be cancelled. */
  async cancel(operationId: string): Promise<OperationRecord> {
    return this.update(operationId, { state: 'cancelled', stage: null });
  }

  /** Startup recovery marks a pending record interrupted; it is not retried. */
  async interrupt(operationId: string): Promise<OperationRecord> {
    return this.update(operationId, { state: 'interrupted', stage: null });
  }

  /** Newest-first page of records. */
  async list(options: ListOperationsOptions = {}): Promise<ListOperationsResult> {
    const limit = options.limit ?? 50;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
      throw new OperationFailure(
        'invalid_transition',
        'list limit must be an integer between 1 and 200',
      );
    }
    const state = options.state ?? null;
    if (state !== null && !OPERATION_STATES.includes(state)) {
      throw new OperationFailure('invalid_transition', `unknown state ${state}`);
    }
    let records = this.listRecords().filter(
      (record) => state === null || record.state === state,
    );
    records.sort((a, b) => {
      if (a.acceptedAt === b.acceptedAt) {
        return a.operationId < b.operationId ? 1 : -1;
      }
      return a.acceptedAt < b.acceptedAt ? 1 : -1;
    });
    const cursor = options.cursor ?? null;
    if (cursor !== null) {
      const index = records.findIndex((record) => record.operationId === cursor);
      records = index === -1 ? records : records.slice(index + 1);
    }
    const page = records.slice(0, limit);
    return {
      operations: page,
      nextCursor: records.length > limit ? (page[page.length - 1]?.operationId ?? null) : null,
      total: records.length,
    };
  }

  /**
   * Enforce retention: terminal records are removed oldest-first until the
   * count and byte budgets hold. Pending records are never removed.
   */
  async prune(): Promise<PruneOperationsResult> {
    return this.withLock(() => {
      const epochs = this.ensureEpochLocked();
      const records = this.listRecords();
      const sizes = new Map<string, number>();
      for (const record of records) {
        try {
          sizes.set(
            record.operationId,
            statSync(this.recordPath(record.operationId)).size,
          );
        } catch {
          sizes.set(record.operationId, 0);
        }
      }
      let count = records.length;
      let bytes = [...sizes.values()].reduce((sum, value) => sum + value, 0);
      const terminal = records
        .filter((record) => isTerminalOperationState(record.state))
        .sort((a, b) => {
          const aTime = a.finishedAt ?? a.updatedAt;
          const bTime = b.finishedAt ?? b.updatedAt;
          if (aTime === bTime) return a.operationId < b.operationId ? -1 : 1;
          return aTime < bTime ? -1 : 1;
        });
      const removed: string[] = [];
      for (const record of terminal) {
        if (count <= this.maxRecords && bytes <= this.maxBytes) break;
        try {
          unlinkSync(this.recordPath(record.operationId));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw new OperationFailure(
              'storage_failed',
              `Failed to prune ${record.operationId}: ${messageOf(error)}`,
            );
          }
        }
        removed.push(record.operationId);
        count -= 1;
        bytes -= sizes.get(record.operationId) ?? 0;
      }

      let retiredEpochs = epochs.retired.length;
      if (epochs.retired.length > this.maxRetiredEpochs) {
        const retired = epochs.retired.slice(0, this.maxRetiredEpochs);
        this.writeEpoch({
          schemaVersion: EPOCH_SCHEMA_VERSION,
          epoch: epochs.epoch,
          retired,
          rotatedAt: epochs.rotatedAt,
        });
        retiredEpochs = retired.length;
      }
      return { removed, kept: count, bytes, retiredEpochs };
    });
  }

  /**
   * Rebuild a lost terminal result from the authoritative committed state.
   *
   * The operation is never re-executed and the committed state is never rolled
   * back. If `lastCommittedOperationId` does not name this operation, nothing
   * is fabricated.
   */
  async recoverFromCommit(
    evidence: CommittedOperationEvidence,
  ): Promise<OperationRecord> {
    let state: StateV2;
    try {
      state = parseStateV2(evidence.state, 'committed state');
    } catch (error) {
      throw new OperationFailure(
        'not_committed',
        `State evidence is not a valid authoritative state: ${messageOf(error)}`,
      );
    }
    const parsed = operationEpochOf(evidence.operationId);
    if (state.lastCommittedOperationId !== evidence.operationId) {
      throw new OperationFailure(
        'not_committed',
        `operation ${evidence.operationId} is not the last committed operation (${String(
          state.lastCommittedOperationId,
        )}); refusing to invent an outcome`,
      );
    }
    const profileId =
      evidence.profileId === undefined
        ? state.activeProfileId
        : evidence.profileId;
    const profile =
      profileId === null ? undefined : state.profiles[profileId];
    if (profileId !== null && evidence.profileId !== undefined && profile === undefined) {
      throw new OperationFailure(
        'not_committed',
        `profile ${profileId} is not in the committed state`,
      );
    }
    const apply: ApplyState = profile?.apply ?? { kind: 'saved' };
    const mapped = applyStateToOperationState(apply);
    const result: JsonValue = {
      recoveredFromCommit: true,
      apply: apply.kind,
    };
    return this.withLock(() => {
      const existing = this.readRecord(evidence.operationId);
      const now = this.nowIso();
      const finishedAt = mapped.finishedAt ?? now;
      const record: OperationRecord = {
        schemaVersion: OPERATION_RECORD_SCHEMA_VERSION,
        operationId: evidence.operationId,
        epoch: parsed.epoch,
        requestDigest:
          existing?.requestDigest ??
          operationRequestDigest({
            kind: 'recovered',
            params: { operationId: evidence.operationId },
            expectedRevision: null,
            subject: profileId,
          }),
        kind: existing?.kind ?? 'recovered',
        subject: existing?.subject ?? profileId,
        state: mapped.state,
        stage: null,
        acceptedAt: existing?.acceptedAt ?? now,
        updatedAt: now,
        finishedAt,
        result: existing?.result ?? result,
        error: null,
        retryOf: existing?.retryOf ?? null,
      };
      this.persistRecord(record);
      return record;
    });
  }
}

interface ParsedOperationPatch {
  readonly state: OperationState | undefined;
  readonly stage: OperationStageValue;
  readonly hasStage: boolean;
  readonly hasResult: boolean;
  readonly result: JsonValue | null;
  readonly hasError: boolean;
  readonly error: { readonly code: string; readonly message: string } | null;
}

type OperationStageValue = OperationRecord['stage'];

function parseOperationPatch(patch: OperationPatch): ParsedOperationPatch {
  let record: Record<string, unknown>;
  try {
    record = expectObject(patch, 'operation patch', [
      'state',
      'stage',
      'result',
      'error',
    ]);
  } catch (error) {
    throw new OperationFailure('invalid_transition', messageOf(error));
  }
  const hasStage = Object.prototype.hasOwnProperty.call(record, 'stage');
  const hasResult = Object.prototype.hasOwnProperty.call(record, 'result');
  const hasError = Object.prototype.hasOwnProperty.call(record, 'error');
  let state: OperationState | undefined;
  if (record['state'] !== undefined) {
    try {
      state = expectLiteral(record['state'], 'patch.state', OPERATION_STATES);
    } catch (error) {
      throw new OperationFailure('invalid_transition', messageOf(error));
    }
  }
  let stage: OperationStageValue = null;
  if (hasStage) {
    if (record['stage'] === null) {
      stage = null;
    } else {
      try {
        stage = expectLiteral(record['stage'], 'patch.stage', OPERATION_STAGES);
      } catch (error) {
        throw new OperationFailure('invalid_transition', messageOf(error));
      }
    }
  }
  let result: JsonValue | null = null;
  if (hasResult) {
    if (record['result'] !== null) {
      try {
        result = expectJsonValue(record['result'], 'patch.result', {
          maxDepth: 8,
          maxBytes: MAX_RESULT_BYTES,
        });
      } catch (error) {
        throw new OperationFailure('invalid_transition', messageOf(error));
      }
    }
  }
  let error: { readonly code: string; readonly message: string } | null = null;
  if (hasError) {
    if (record['error'] !== null) {
      try {
        const detail = expectObject(record['error'], 'patch.error', [
          'code',
          'message',
        ]);
        error = {
          code: expectString(detail['code'], 'patch.error.code', {
            minLength: 1,
            maxLength: 64,
            pattern: /^[a-z][a-z0-9_]*$/,
            patternHint: 'a lowercase error code',
          }),
          message: expectString(detail['message'], 'patch.error.message', {
            minLength: 1,
            maxLength: 2048,
          }),
        };
      } catch (cause) {
        throw new OperationFailure('invalid_transition', messageOf(cause));
      }
    }
  }
  return {
    state,
    stage,
    hasStage,
    hasResult,
    result,
    hasError,
    error,
  };
}
