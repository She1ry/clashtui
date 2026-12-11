/**
 * Local IPC v1: envelope, error codes, limits and handshake shape.
 *
 * Transport is HTTP/JSON over one Unix socket. There is no TCP listener and
 * no fallback: a transport failure is reported as `daemon_unavailable` and a
 * client must never write state files directly instead.
 */

import type { JsonValue } from '../config/json.js';
import type { OperationFailureCode } from '../operations/types.js';

export const PROTOCOL_VERSION = 1;

/** Request/response body limit (design §2). */
export const MAX_BODY_BYTES = 4 * 1024 * 1024;
/** Per-client observation queue limit. */
export const MAX_EVENT_QUEUE = 256;
export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 200;
export const MAX_WAIT_MS = 120_000;

export const DAEMON_CAPABILITIES = [
  'profiles.v1',
  'profiles.activation-plan.v1',
  'schedule.v1',
  'operations.v1',
  'observe.v1',
  'core-status.v1',
  // `GET /v1/app/ip?fresh=1` bypasses a still-valid cache and answers with the
  // source/target/time/region of the run it actually performed.
  'exit-ip.fresh.v1',
] as const;

export type DaemonCapability = (typeof DAEMON_CAPABILITIES)[number];

/** Protocol error codes; clients must distinguish every one of these. */
export const IPC_ERROR_CODES = [
  'unauthorized',
  'protocol_mismatch',
  'daemon_unavailable',
  'revision_conflict',
  'queue_full',
  'needs_administration',
  'recovery_required',
  'outcome_unknown',
  'operation_conflict',
  'epoch_mismatch',
  'invalid_operation_id',
  'operation_not_found',
  'invalid_transition',
  'not_committed',
  'storage_corrupt',
  'storage_failed',
  'message_too_large',
  'invalid_request',
  'not_found',
  'unknown_method',
  'internal_error',
] as const;

export type IpcErrorCode = (typeof IPC_ERROR_CODES)[number];

/** Client-side only: a transport timeout, never a business outcome. */
export type ClientErrorCode = IpcErrorCode | 'ipc_timeout' | 'invalid_response';

export interface IpcError {
  readonly code: IpcErrorCode;
  readonly message: string;
}

export interface IpcEnvelope<T = JsonValue> {
  readonly ok: boolean;
  readonly protocol: 1;
  readonly revision?: number;
  readonly data?: T;
  readonly error?: IpcError;
}

export interface Handshake {
  readonly protocol: 1;
  readonly capabilities: readonly DaemonCapability[];
  readonly daemonVersion: string;
  readonly instanceId: string;
  readonly stateRevision: number;
  readonly operationEpoch: string;
}

export function successEnvelope<T extends JsonValue>(
  data: T,
  revision?: number,
): IpcEnvelope<T> {
  return {
    ok: true,
    protocol: PROTOCOL_VERSION,
    ...(revision === undefined ? {} : { revision }),
    data,
  };
}

export function errorEnvelope(code: IpcErrorCode, message: string): IpcEnvelope {
  return {
    ok: false,
    protocol: PROTOCOL_VERSION,
    error: { code, message: redactMessage(message) },
  };
}

/**
 * Error messages never carry tokens, full subscription URLs or a controller
 * secret. The daemon already avoids echoing them; this is a final guard.
 */
export function redactMessage(message: string): string {
  return message
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/\/\/[^\s/@:]+:[^\s/@]+@/g, '//[redacted]@')
    .replace(
      /(token|secret|password)=([^&\s]+)/gi,
      (_match, key: string) => `${key}=[redacted]`,
    )
    .slice(0, 4096);
}

export function httpStatusFor(code: IpcErrorCode): number {
  switch (code) {
    case 'unauthorized':
      return 401;
    case 'needs_administration':
      return 403;
    case 'not_found':
    case 'unknown_method':
      return 404;
    case 'operation_not_found':
      return 404;
    case 'operation_conflict':
    case 'outcome_unknown':
    case 'epoch_mismatch':
    case 'revision_conflict':
      return 409;
    case 'message_too_large':
      return 413;
    case 'queue_full':
      return 429;
    case 'protocol_mismatch':
    case 'invalid_operation_id':
    case 'invalid_transition':
    case 'invalid_request':
    case 'not_committed':
      return 400;
    case 'recovery_required':
    case 'storage_corrupt':
    case 'storage_failed':
    case 'daemon_unavailable':
      return 503;
    case 'internal_error':
      return 500;
  }
}

/** Map an operation-store decision failure to its protocol code. */
export function operationFailureToIpc(
  code: OperationFailureCode,
): IpcErrorCode {
  switch (code) {
    case 'operation_conflict':
    case 'outcome_unknown':
    case 'epoch_mismatch':
    case 'invalid_operation_id':
    case 'operation_not_found':
    case 'invalid_transition':
    case 'not_committed':
    case 'storage_corrupt':
    case 'storage_failed':
    case 'queue_full':
      return code;
  }
}

export function isIpcErrorCode(value: string): value is IpcErrorCode {
  return (IPC_ERROR_CODES as readonly string[]).includes(value);
}

/** Strict envelope validation for clients. */
export function parseEnvelope(value: unknown): IpcEnvelope<JsonValue> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ProtocolFormatError('response is not a JSON object');
  }
  const record = value as Record<string, unknown>;
  if (record['protocol'] !== PROTOCOL_VERSION) {
    throw new ProtocolFormatError(
      `response protocol ${JSON.stringify(record['protocol'])} is not ${String(PROTOCOL_VERSION)}`,
    );
  }
  if (typeof record['ok'] !== 'boolean') {
    throw new ProtocolFormatError("response is missing a boolean 'ok'");
  }
  if (record['ok'] === false) {
    const error = record['error'];
    if (typeof error !== 'object' || error === null) {
      throw new ProtocolFormatError("error response is missing 'error'");
    }
    const detail = error as Record<string, unknown>;
    if (
      typeof detail['code'] !== 'string' ||
      !isIpcErrorCode(detail['code'])
    ) {
      throw new ProtocolFormatError('error response has an unknown code');
    }
    return {
      ok: false,
      protocol: PROTOCOL_VERSION,
      error: {
        code: detail['code'],
        message:
          typeof detail['message'] === 'string' ? detail['message'] : '',
      },
    };
  }
  return {
    ok: true,
    protocol: PROTOCOL_VERSION,
    ...(typeof record['revision'] === 'number'
      ? { revision: record['revision'] }
      : {}),
    ...(record['data'] === undefined
      ? {}
      : { data: record['data'] as JsonValue }),
  };
}

export class ProtocolFormatError extends Error {
  readonly code = 'invalid_response' as const;

  constructor(message: string) {
    super(message);
    this.name = 'ProtocolFormatError';
  }
}
