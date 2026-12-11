/**
 * Operation records: accepted work, its lifecycle and its bounded result.
 *
 * Every mutation is persisted before it is acknowledged: the acceptance record
 * exists before any work starts, so a client that lost the connection can
 * query the same operation ID instead of replaying it. Results are bounded and
 * the request itself is never stored — only a digest over the normalized
 * parameters, the expected revision and the subject.
 */

import { createHash } from 'node:crypto';

import {
  isOperationId,
  parseOperationId,
  type ParsedOperationId,
} from '../config/ids.js';
import {
  JsonShapeError,
  canonicalJson,
  expectInteger,
  expectJsonValue,
  expectLiteral,
  expectNullableTimestamp,
  expectObject,
  expectString,
  expectTimestamp,
  type JsonValue,
} from '../config/json.js';

/** Persisted operation states (design §7). */
export type OperationState =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'completed_unconfirmed'
  | 'failed'
  | 'cancelled'
  | 'interrupted'
  | 'recovery_required';

export const OPERATION_STATES: readonly OperationState[] = [
  'queued',
  'running',
  'succeeded',
  'completed_unconfirmed',
  'failed',
  'cancelled',
  'interrupted',
  'recovery_required',
];

/** Terminal states; the rest are pending and are never pruned. */
export const TERMINAL_OPERATION_STATES: readonly OperationState[] = [
  'succeeded',
  'completed_unconfirmed',
  'failed',
  'cancelled',
  'interrupted',
  'recovery_required',
];

export function isTerminalOperationState(state: OperationState): boolean {
  return TERMINAL_OPERATION_STATES.includes(state);
}

/** Progress stages; never success states. */
export type OperationStage =
  | 'fetching'
  | 'rendering'
  | 'validating'
  | 'applying'
  | 'recovering';

export const OPERATION_STAGES: readonly OperationStage[] = [
  'fetching',
  'rendering',
  'validating',
  'applying',
  'recovering',
];

/** Stable protocol failure codes for operation-store decisions. */
export type OperationFailureCode =
  | 'operation_conflict'
  | 'outcome_unknown'
  | 'epoch_mismatch'
  | 'invalid_operation_id'
  | 'operation_not_found'
  | 'invalid_transition'
  | 'not_committed'
  | 'storage_corrupt'
  | 'storage_failed'
  | 'queue_full';

/** Store decision failure; `code` is part of the IPC envelope contract. */
export class OperationFailure extends Error {
  readonly code: OperationFailureCode;

  constructor(code: OperationFailureCode, message: string) {
    super(message);
    this.name = 'OperationFailure';
    this.code = code;
  }
}

export interface OperationErrorDetail {
  readonly code: string;
  readonly message: string;
}

/** One persisted operation. */
export interface OperationRecord {
  readonly schemaVersion: 1;
  readonly operationId: string;
  readonly epoch: string;
  /** SHA-256 over the normalized request; the request itself is not stored. */
  readonly requestDigest: string;
  readonly kind: string;
  /** Profile ID or another bounded subject label; never a secret. */
  readonly subject: string | null;
  readonly state: OperationState;
  readonly stage: OperationStage | null;
  readonly acceptedAt: string;
  readonly updatedAt: string;
  readonly finishedAt: string | null;
  readonly result: JsonValue | null;
  readonly error: OperationErrorDetail | null;
  readonly retryOf: string | null;
}

export const OPERATION_RECORD_SCHEMA_VERSION = 1;

/** Default retention from design §11. */
export const DEFAULT_MAX_RECORDS = 1000;
export const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
export const DEFAULT_MAX_RETIRED_EPOCHS = 64;

/** Bound on free-form result payloads. */
export const MAX_RESULT_BYTES = 64 * 1024;

/** Digest input; callers pass raw parameters that must not be persisted. */
export interface OperationDigestInput {
  readonly kind: string;
  readonly params: unknown;
  readonly expectedRevision: number | null;
  readonly subject: string | null;
}

/**
 * Compute the request identity digest.
 *
 * Parameters are validated as JSON and canonicalized (sorted keys), so the
 * same logical request always produces the same digest. The parameters are
 * then discarded; only the digest is stored.
 */
export function operationRequestDigest(input: OperationDigestInput): string {
  const kind = expectString(input.kind, 'request.kind', {
    minLength: 1,
    maxLength: 64,
    pattern: /^[a-z][a-z0-9_.-]*$/,
    patternHint: 'a lowercase operation kind',
  });
  const params = expectJsonValue(input.params, 'request.params', {
    maxDepth: 12,
    maxBytes: 256 * 1024,
  });
  const expectedRevision =
    input.expectedRevision === null
      ? null
      : expectInteger(input.expectedRevision, 'request.expectedRevision', { min: 0 });
  const subject =
    input.subject === null
      ? null
      : expectString(input.subject, 'request.subject', { minLength: 1, maxLength: 128 });
  return createHash('sha256')
    .update(
      canonicalJson({
        kind,
        params,
        expectedRevision,
        subject,
      }),
    )
    .digest('hex');
}

function parseErrorDetail(value: unknown, where: string): OperationErrorDetail | null {
  if (value === null) return null;
  const record = expectObject(value, where, ['code', 'message']);
  return {
    code: expectString(record['code'], `${where}.code`, {
      minLength: 1,
      maxLength: 64,
      pattern: /^[a-z][a-z0-9_]*$/,
      patternHint: 'a lowercase error code',
    }),
    message: expectString(record['message'], `${where}.message`, {
      minLength: 1,
      maxLength: 2048,
    }),
  };
}

function parseRequestDigest(value: unknown, where: string): string {
  return expectString(value, where, {
    pattern: /^[0-9a-f]{64}$/,
    patternHint: 'a lowercase SHA-256 digest',
  });
}

/** Validate an already-decoded operation record. */
export function parseOperationRecord(
  value: unknown,
  where = 'operation record',
): OperationRecord {
  const record = expectObject(value, where, [
    'schemaVersion',
    'operationId',
    'epoch',
    'requestDigest',
    'kind',
    'subject',
    'state',
    'stage',
    'acceptedAt',
    'updatedAt',
    'finishedAt',
    'result',
    'error',
    'retryOf',
  ]);
  const schemaVersion = expectInteger(record['schemaVersion'], `${where}.schemaVersion`);
  if (schemaVersion !== OPERATION_RECORD_SCHEMA_VERSION) {
    throw new JsonShapeError(
      `${where}: unsupported operation record schema version ${String(schemaVersion)}`,
    );
  }
  const operationId = expectString(record['operationId'], `${where}.operationId`);
  const parsed = parseOperationId(operationId);
  if (!isOperationId(operationId) || parsed === undefined) {
    throw new JsonShapeError(
      `${where}.operationId: expected an operation ID (op_<epoch>_<nonce>)`,
    );
  }
  const epoch = expectString(record['epoch'], `${where}.epoch`, {
    pattern: /^[0-9a-f]{16}$/,
    patternHint: 'a 16-hex operation epoch',
  });
  if (parsed.epoch !== epoch) {
    throw new JsonShapeError(
      `${where}.epoch: ${epoch} does not match the operation ID epoch ${parsed.epoch}`,
    );
  }
  const state = expectLiteral(record['state'], `${where}.state`, OPERATION_STATES);
  const stage =
    record['stage'] === null
      ? null
      : expectLiteral(record['stage'], `${where}.stage`, OPERATION_STAGES);
  const finishedAt = expectNullableTimestamp(record['finishedAt'], `${where}.finishedAt`);
  if (isTerminalOperationState(state)) {
    if (finishedAt === null) {
      throw new JsonShapeError(`${where}: a terminal state requires finishedAt`);
    }
    if (stage !== null) {
      throw new JsonShapeError(`${where}: a terminal state must not carry a stage`);
    }
  } else if (finishedAt !== null) {
    throw new JsonShapeError(`${where}: a pending state must not carry finishedAt`);
  }
  const retryOf = record['retryOf'];
  if (retryOf === undefined) {
    throw new JsonShapeError(`${where}.retryOf: missing required field`);
  }
  if (retryOf !== null) {
    const retryId = expectString(retryOf, `${where}.retryOf`);
    if (!isOperationId(retryId)) {
      throw new JsonShapeError(`${where}.retryOf: expected an operation ID`);
    }
  }
  return {
    schemaVersion: OPERATION_RECORD_SCHEMA_VERSION,
    operationId,
    epoch,
    requestDigest: parseRequestDigest(record['requestDigest'], `${where}.requestDigest`),
    kind: expectString(record['kind'], `${where}.kind`, {
      minLength: 1,
      maxLength: 64,
      pattern: /^[a-z][a-z0-9_.-]*$/,
      patternHint: 'a lowercase operation kind',
    }),
    subject:
      record['subject'] === null
        ? null
        : expectString(record['subject'], `${where}.subject`, {
            minLength: 1,
            maxLength: 128,
          }),
    state,
    stage,
    acceptedAt: expectTimestamp(record['acceptedAt'], `${where}.acceptedAt`),
    updatedAt: expectTimestamp(record['updatedAt'], `${where}.updatedAt`),
    finishedAt,
    result:
      record['result'] === null
        ? null
        : expectJsonValue(record['result'], `${where}.result`, {
            maxDepth: 8,
            maxBytes: MAX_RESULT_BYTES,
          }),
    error: parseErrorDetail(record['error'], `${where}.error`),
    retryOf: retryOf as string | null,
  };
}

/** Serialize a validated record as stable JSON. */
export function serializeOperationRecord(record: OperationRecord): string {
  return `${JSON.stringify(parseOperationRecord(record), null, 2)}\n`;
}

/** Persisted epoch registry (ID epoch + bounded retired history). */
export interface EpochState {
  readonly schemaVersion: 1;
  readonly epoch: string;
  readonly retired: readonly string[];
  readonly rotatedAt: string;
}

export const EPOCH_SCHEMA_VERSION = 1;

export function parseEpochState(value: unknown, where = 'epoch.json'): EpochState {
  const record = expectObject(value, where, [
    'schemaVersion',
    'epoch',
    'retired',
    'rotatedAt',
  ]);
  const schemaVersion = expectInteger(record['schemaVersion'], `${where}.schemaVersion`);
  if (schemaVersion !== EPOCH_SCHEMA_VERSION) {
    throw new JsonShapeError(
      `${where}: unsupported epoch schema version ${String(schemaVersion)}`,
    );
  }
  const epoch = expectString(record['epoch'], `${where}.epoch`, {
    pattern: /^[0-9a-f]{16}$/,
    patternHint: 'a 16-hex epoch',
  });
  const retiredRaw = record['retired'];
  if (!Array.isArray(retiredRaw)) {
    throw new JsonShapeError(`${where}.retired: expected an array`);
  }
  const retired = retiredRaw.map((entry, index) =>
    expectString(entry, `${where}.retired[${String(index)}]`, {
      pattern: /^[0-9a-f]{16}$/,
      patternHint: 'a 16-hex epoch',
    }),
  );
  if (retired.includes(epoch)) {
    throw new JsonShapeError(`${where}: the current epoch must not be retired`);
  }
  if (new Set(retired).size !== retired.length) {
    throw new JsonShapeError(`${where}: retired epochs must be unique`);
  }
  return {
    schemaVersion: EPOCH_SCHEMA_VERSION,
    epoch,
    retired,
    rotatedAt: expectTimestamp(record['rotatedAt'], `${where}.rotatedAt`),
  };
}

export function serializeEpochState(state: EpochState): string {
  return `${JSON.stringify(parseEpochState(state), null, 2)}\n`;
}

/** `epoch` of an operation ID, or a protocol failure for malformed IDs. */
export function operationEpochOf(operationId: string): ParsedOperationId {
  const parsed = parseOperationId(operationId);
  if (parsed === undefined) {
    throw new OperationFailure(
      'invalid_operation_id',
      `invalid operation ID ${JSON.stringify(operationId)}; expected op_<epoch>_<nonce>`,
    );
  }
  return parsed;
}

/** Patch accepted by `OperationStore.update`. */
export interface OperationPatch {
  readonly state?: OperationState;
  readonly stage?: OperationStage | null;
  readonly result?: JsonValue | null;
  readonly error?: OperationErrorDetail | null;
}

/** Accept decision: newly persisted or the original record for a replay. */
export interface AcceptOperationResult {
  readonly kind: 'accepted' | 'existing';
  readonly record: OperationRecord;
}

/** Query decision; `outcome_unknown` is never retried automatically. */
export type OperationQueryResult =
  | { readonly kind: 'found'; readonly record: OperationRecord }
  | { readonly kind: 'not_found'; readonly operationId: string }
  | {
      readonly kind: 'outcome_unknown';
      readonly operationId: string;
      readonly epoch: string;
    };

export interface ListOperationsOptions {
  readonly limit?: number;
  /** Return records accepted before this operation ID. */
  readonly cursor?: string | null;
  readonly state?: OperationState | null;
}

export interface ListOperationsResult {
  readonly operations: readonly OperationRecord[];
  readonly nextCursor: string | null;
  readonly total: number;
}
