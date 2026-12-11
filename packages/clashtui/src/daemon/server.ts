/**
 * Local IPC v1 HTTP/JSON server on a Unix socket.
 *
 * There is no TCP listener and no fallback. Every request is authenticated
 * with the per-instance token; request/response bodies are limited; errors use
 * the stable envelope. Observation streams are bounded per client (256 queued
 * events) and a slow consumer is disconnected instead of growing memory.
 */

import { chmodSync, statfsSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { dirname } from 'node:path';

import type { InstanceRecord } from '../config/instance.js';
import { readStateV2, type StateV2 } from '../config/state-v2.js';
import {
  expectInteger,
  expectObject,
  expectString,
  type JsonValue,
} from '../config/json.js';
import { isOperationId } from '../config/ids.js';
import type { CoreState } from '../application/activation.js';
import {
  OperationFailure,
  OPERATION_STATES,
  isTerminalOperationState,
  type OperationRecord,
  type OperationStore,
} from '../operations/index.js';
import {
  DAEMON_CAPABILITIES,
  DEFAULT_PAGE_LIMIT,
  MAX_BODY_BYTES,
  MAX_EVENT_QUEUE,
  MAX_PAGE_LIMIT,
  MAX_WAIT_MS,
  PROTOCOL_VERSION,
  errorEnvelope,
  httpStatusFor,
  operationFailureToIpc,
  redactMessage,
  successEnvelope,
  type IpcEnvelope,
  type IpcErrorCode,
} from '../ipc/protocol.js';
import {
  RecoveryRequiredError,
  type MutationGate,
} from '../application/recovery.js';
import type { OperationTask, OperationRunner } from './operations-runner.js';
import {
  ApplicationError,
  type DaemonApplication,
  type TrafficSnapshot,
} from './application.js';
import {
  BoundedEventQueue,
  OBSERVATION_TOPICS,
  ObservationHub,
  isObservationTopic,
  type ObservationEvent,
  type ObservationTopic,
} from './observations.js';

/** A status snapshot may not wait longer than this on the core probe. */
const CORE_STATUS_TIMEOUT_MS = 2_000;

/** Free/used bytes of the filesystem holding `path`. Never throws. */
function readDiskUsage(
  path: string,
): { readonly usedBytes: number; readonly freeBytes: number } | null {
  try {
    const stats = statfsSync(path);
    const blockSize = Number(stats.bsize);
    if (!(blockSize > 0)) return null;
    const total = Number(stats.blocks) * blockSize;
    const free = Number(stats.bavail) * blockSize;
    if (!Number.isFinite(total) || !Number.isFinite(free)) return null;
    return { usedBytes: Math.max(0, total - free), freeBytes: Math.max(0, free) };
  } catch {
    return null;
  }
}

export interface DaemonStatusSnapshot {
  readonly instance: {
    readonly instanceId: string;
    readonly user: string;
    readonly backend: string;
    readonly services: InstanceRecord['services'];
    readonly endpoints: InstanceRecord['endpoints'];
  };
  readonly state: {
    readonly revision: number;
    readonly activeProfileId: string | null;
    readonly activeGenerationId: string | null;
    readonly lastCommittedOperationId: string | null;
    readonly updatedAt: string;
  } | null;
  readonly profiles: readonly {
    readonly profileId: string;
    readonly name: string;
    readonly apply: string;
    readonly savedGenerationId: string | null;
    readonly scheduleEnabled: boolean;
    readonly nextDueAt: string | null;
  }[];
  readonly daemon: {
    readonly pid: number;
    readonly startedAt: string;
    readonly operationEpoch: string;
    readonly pendingOperations: number;
    readonly runningOperations: number;
  };
  readonly recovery: {
    readonly blocked: boolean;
    readonly reason: string | null;
  };
  /**
   * Read-only core view. `version` stays `null` when the controller cannot be
   * asked (or answers with something unusable); the TUI shows that as "not
   * reported", which is a different statement from `unknown`.
   */
  readonly core: {
    readonly state: CoreState;
    readonly version: string | null;
  };
  /**
   * Measured throughput. `null` means nothing could be measured (no probe, or
   * the controller did not answer); rates inside a present sample are `null`
   * until two samples exist.
   */
  readonly traffic: TrafficSnapshot | null;
  /**
   * Instance filesystem usage, or `null` when it could not be read. The TUI
   * shows that as "not reported" rather than as zero bytes free.
   */
  readonly disk: {
    readonly usedBytes: number;
    readonly freeBytes: number;
  } | null;
}

export interface DaemonServerOptions {  readonly socketPath: string;
  readonly token: string;
  readonly instance: InstanceRecord;
  readonly statePath: string;
  readonly operationStore: OperationStore;
  readonly runner: OperationRunner;
  readonly handlers: ReadonlyMap<string, OperationTask>;
  readonly gate: MutationGate;
  readonly operationEpoch: string;
  readonly daemonVersion: string;
  readonly startedAt: string;
  readonly observations?: ObservationHub;
  readonly application?: DaemonApplication;
  readonly maxBodyBytes?: number;
  readonly now?: () => Date;
}

export interface DaemonServer {
  readonly httpServer: Server;
  readonly socketPath: string;
  start(): Promise<void>;
  close(): Promise<void>;
}

class RequestError extends Error {
  readonly code: IpcErrorCode;
  readonly status: number;

  constructor(code: IpcErrorCode, message: string) {
    super(message);
    this.name = 'RequestError';
    this.code = code;
    this.status = httpStatusFor(code);
  }
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function authorized(req: IncomingMessage, token: string): boolean {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const provided = Buffer.from(header.slice('Bearer '.length));
  const expected = digest(token);
  const actual = digest(provided.toString('utf8'));
  return (
    provided.byteLength > 0 &&
    actual.byteLength === expected.byteLength &&
    timingSafeEqual(actual, expected)
  );
}

function send(
  res: ServerResponse,
  status: number,
  envelope: IpcEnvelope,
): void {
  const text = JSON.stringify(envelope);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(text, 'utf8')),
    'cache-control': 'no-store',
  });
  res.end(text);
}

async function readJsonBody(
  req: IncomingMessage,
  limit: number,
): Promise<unknown> {
  const declared = req.headers['content-length'];
  if (declared !== undefined) {
    const size = Number(declared);
    if (Number.isFinite(size) && size > limit) {
      throw new RequestError(
        'message_too_large',
        `request body is ${String(size)} bytes; the limit is ${String(limit)}`,
      );
    }
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    total += buffer.byteLength;
    if (total > limit) {
      throw new RequestError(
        'message_too_large',
        `request body exceeds the ${String(limit)}-byte limit`,
      );
    }
    chunks.push(buffer);
  }
  if (total === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RequestError('invalid_request', 'request body is not valid JSON');
  }
}

function pageLimit(raw: string | null): number {
  if (raw === null) return DEFAULT_PAGE_LIMIT;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_PAGE_LIMIT) {
    throw new RequestError(
      'invalid_request',
      `limit must be an integer between 1 and ${String(MAX_PAGE_LIMIT)}`,
    );
  }
  return value;
}

function waitMs(raw: string | null): number {
  if (raw === null) return 0;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_WAIT_MS) {
    throw new RequestError(
      'invalid_request',
      `wait must be an integer between 0 and ${String(MAX_WAIT_MS)}`,
    );
  }
  return value;
}

function operationData(record: OperationRecord): JsonValue {
  return record as unknown as JsonValue;
}

class EventWriter {
  private readonly res: ServerResponse;
  private readonly unsubscribe: () => void;
  private readonly queue = new BoundedEventQueue(MAX_EVENT_QUEUE);
  private blocked = false;
  private closed = false;

  constructor(res: ServerResponse, unsubscribe: () => void) {
    this.res = res;
    this.unsubscribe = unsubscribe;
  }

  push(event: ObservationEvent): void {
    if (this.closed) return;
    if (!this.queue.push(JSON.stringify(event))) {
      // Slow consumer: disconnect rather than grow without bound. The client
      // reconnects and queries current state.
      this.fail();
      return;
    }
    this.flush();
  }

  private flush(): void {
    if (this.blocked || this.closed) return;
    for (;;) {
      const line = this.queue.shift();
      if (line === undefined) return;
      const writable = this.res.write(`${line}\n`);
      if (!writable) {
        this.blocked = true;
        this.res.once('drain', () => {
          this.blocked = false;
          this.flush();
        });
        return;
      }
    }
  }

  private fail(): void {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribe();
    this.res.destroy();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribe();
    try {
      this.res.end();
    } catch {
      // Ignore.
    }
  }
}

export function createDaemonServer(
  options: DaemonServerOptions,
): DaemonServer {
  const observations = options.observations ?? new ObservationHub();
  const maxBodyBytes = options.maxBodyBytes ?? MAX_BODY_BYTES;
  const eventWriters = new Set<EventWriter>();
  const now = options.now ?? (() => new Date());

  const statusSnapshot = async (): Promise<DaemonStatusSnapshot> => {
    // A status read must not fail (or stall past its own bound) because the
    // controller is unreachable; the application probe is already bounded and
    // is still wrapped here so a throwing implementation cannot break status.
    const readCore = async (): Promise<{ state: CoreState; version: string | null }> => {
      const probe = options.application?.coreStatus;
      if (probe === undefined) return { state: 'unknown', version: null };
      const deadline = new Promise<null>((resolve) => {
        const timer = setTimeout(() => {
          resolve(null);
        }, CORE_STATUS_TIMEOUT_MS);
        timer.unref?.();
      });
      try {
        // Bounded here too: a status read may not hang on a probe that never
        // settles, whatever the application implementation does.
        const value = await Promise.race([probe(), deadline]);
        if (value === null) return { state: 'unknown', version: null };
        return { state: value.state, version: value.version };
      } catch {
        return { state: 'unknown', version: null };
      }
    };
    const state = readStateV2(options.statePath);
    const readTraffic = async (): Promise<TrafficSnapshot | null> => {
      const probe = options.application?.traffic;
      if (probe === undefined) return null;
      try {
        // Bounded like the core probe: a status read may not hang on traffic.
        return await Promise.race([
          probe(),
          new Promise<null>((resolve) => {
            const timer = setTimeout(() => {
              resolve(null);
            }, CORE_STATUS_TIMEOUT_MS);
            timer.unref?.();
          }),
        ]);
      } catch {
        return null;
      }
    };
    const profiles =
      state === undefined
        ? []
        : Object.values(state.profiles)
            .map((profile) => ({
              profileId: profile.profileId,
              name: profile.name,
              apply: profile.apply.kind,
              savedGenerationId: profile.saved?.generationId ?? null,
              scheduleEnabled: profile.schedule.enabled,
              nextDueAt: profile.schedule.nextDueAt,
            }))
            .sort((a, b) => a.profileId.localeCompare(b.profileId));
    return {
      instance: {
        instanceId: options.instance.instanceId,
        user: options.instance.user,
        backend: options.instance.backend,
        services: options.instance.services,
        endpoints: options.instance.endpoints,
      },
      state:
        state === undefined
          ? null
          : {
              revision: state.revision,
              activeProfileId: state.activeProfileId,
              activeGenerationId: state.activeGenerationId,
              lastCommittedOperationId: state.lastCommittedOperationId,
              updatedAt: state.updatedAt,
            },
      profiles,
      daemon: {
        pid: process.pid,
        startedAt: options.startedAt,
        operationEpoch: options.operationEpoch,
        pendingOperations: options.runner.pending,
        runningOperations: options.runner.running,
      },
      recovery: {
        blocked: options.gate.blocked,
        reason: options.gate.blockReason,
      },
      core: await readCore(),
      traffic: await readTraffic(),
      // `<root>/state/current.json` → `<root>`, so the status reports the
      // filesystem the instance actually grows on.
      disk: readDiskUsage(dirname(dirname(options.statePath))),
    };
  };

  const handle = async (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> => {
    if (!authorized(req, options.token)) {
      throw new RequestError(
        'unauthorized',
        'missing or invalid instance token; only the owning OS user may use this socket',
      );
    }
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (method === 'GET' && path === '/v1/handshake') {
      const state = readStateV2(options.statePath);
      send(
        res,
        200,
        successEnvelope(
          {
            protocol: PROTOCOL_VERSION,
            capabilities: [...DAEMON_CAPABILITIES],
            daemonVersion: options.daemonVersion,
            instanceId: options.instance.instanceId,
            stateRevision: state?.revision ?? 0,
            operationEpoch: options.operationEpoch,
          } as unknown as JsonValue,
          state?.revision ?? 0,
        ),
      );
      return;
    }

    if (method === 'GET' && path === '/v1/status') {
      const snapshot = await statusSnapshot();
      send(
        res,
        200,
        successEnvelope(
          snapshot as unknown as JsonValue,
          snapshot.state?.revision ?? 0,
        ),
      );
      return;
    }

    if (path === '/v1/operations' && method === 'GET') {
      const limit = pageLimit(url.searchParams.get('limit'));
      const cursor = url.searchParams.get('cursor');
      const state = url.searchParams.get('state');
      if (state !== null && !OPERATION_STATES.includes(state as never)) {
        throw new RequestError('invalid_request', `unknown state ${state}`);
      }
      const page = await options.operationStore.list({
        limit,
        ...(cursor === null ? {} : { cursor }),
        ...(state === null ? {} : { state: state as never }),
      });
      send(
        res,
        200,
        successEnvelope({
          operations: page.operations as unknown as JsonValue,
          nextCursor: page.nextCursor,
          total: page.total,
        } as unknown as JsonValue),
      );
      return;
    }

    if (path === '/v1/operations' && method === 'POST') {
      const body = await readJsonBody(req, maxBodyBytes);
      let record: Record<string, unknown>;
      try {
        record = expectObject(body, 'request', [
          'operationId',
          'kind',
          'params',
          'expectedRevision',
          'subject',
        ]);
      } catch (error) {
        throw new RequestError(
          'invalid_request',
          error instanceof Error ? error.message : String(error),
        );
      }
      const operationId = expectString(record['operationId'], 'operationId');
      if (!isOperationId(operationId)) {
        throw new RequestError(
          'invalid_operation_id',
          `invalid operation ID ${JSON.stringify(operationId)}`,
        );
      }
      const kind = expectString(record['kind'], 'kind', { minLength: 1, maxLength: 64 });
      const expectedRevision =
        record['expectedRevision'] === null
          ? null
          : expectInteger(record['expectedRevision'], 'expectedRevision', { min: 0 });
      const subject =
        record['subject'] === undefined || record['subject'] === null
          ? null
          : expectString(record['subject'], 'subject', { maxLength: 128 });
      const task = options.handlers.get(kind);
      if (task === undefined) {
        throw new RequestError(
          'unknown_method',
          `no handler is registered for operation kind ${JSON.stringify(kind)}`,
        );
      }
      try {
        options.gate.assertWritable();
      } catch (error) {
        if (error instanceof RecoveryRequiredError) {
          throw new RequestError('recovery_required', error.message);
        }
        throw error;
      }
      const result = await options.runner.submit(
        {
          operationId,
          kind,
          params: record['params'] ?? null,
          expectedRevision,
          subject,
        },
        task,
      );
      send(
        res,
        result.accepted ? 202 : 200,
        successEnvelope(
          {
            accepted: result.accepted,
            operation: operationData(result.record),
          } as unknown as JsonValue,
        ),
      );
      return;
    }

    const operationMatch = /^\/v1\/operations\/([^/]+)(\/cancel)?$/.exec(path);
    if (operationMatch !== null) {
      const operationId = decodeURIComponent(operationMatch[1] as string);
      if (!isOperationId(operationId)) {
        throw new RequestError(
          'invalid_operation_id',
          `invalid operation ID ${JSON.stringify(operationId)}`,
        );
      }
      if (operationMatch[2] === '/cancel') {
        if (method !== 'POST') {
          throw new RequestError('not_found', 'use POST to cancel an operation');
        }
        const result = await options.runner.cancel(operationId);
        send(
          res,
          200,
          successEnvelope({
            operation: operationData(result.record),
            mode: result.mode,
          } as unknown as JsonValue),
        );
        return;
      }
      if (method !== 'GET') {
        throw new RequestError('not_found', 'unsupported method');
      }
      const wait = waitMs(url.searchParams.get('wait'));
      if (wait === 0) {
        const record = await options.runner.get(operationId);
        if (record === undefined) {
          throw new RequestError(
            'operation_not_found',
            `operation ${operationId} is not known in this instance`,
          );
        }
        send(
          res,
          200,
          successEnvelope({
            operation: operationData(record),
            timedOut: false,
          } as unknown as JsonValue),
        );
        return;
      }
      const waited = await options.runner.wait(operationId, wait);
      send(
        res,
        200,
        successEnvelope({
          operation: operationData(waited.record),
          timedOut: waited.timedOut,
        } as unknown as JsonValue),
      );
      return;
    }

    if (path === '/v1/app' || path.startsWith('/v1/app/')) {
      if (options.application === undefined) {
        throw new RequestError(
          'not_found',
          'this daemon has no application routes assembled',
        );
      }
      // The application router owns query parsing (limits, filters, expected
      // revisions), so the subpath must carry the query string with it.
      const subpath = `${path.slice('/v1/app'.length) || '/'}${url.search}`;
      let body: unknown;
      if (method !== 'GET' && method !== 'HEAD') {
        const length = Number(req.headers['content-length'] ?? '0');
        body = length > 0 ? await readJsonBody(req, maxBodyBytes) : null;
      }
      try {
        const data = await options.application.dispatch(method, subpath, body);
        const state = readStateV2(options.statePath);
        send(
          res,
          200,
          successEnvelope(data, state?.revision ?? 0),
        );
      } catch (error) {
        if (error instanceof ApplicationError) {
          throw new RequestError(error.code, error.message);
        }
        throw error;
      }
      return;
    }

    if (path === '/v1/events' && method === 'GET') {
      const topicsRaw = url.searchParams.get('topics');
      const topics: ObservationTopic[] = [];
      if (topicsRaw === null || topicsRaw.trim() === '') {
        topics.push(...OBSERVATION_TOPICS);
      } else {
        for (const raw of topicsRaw.split(',')) {
          const topic = raw.trim();
          if (topic === '') continue;
          if (!isObservationTopic(topic)) {
            throw new RequestError(
              'invalid_request',
              `unknown observation topic ${JSON.stringify(topic)}`,
            );
          }
          topics.push(topic);
        }
      }
      if (topics.length === 0) {
        throw new RequestError(
          'invalid_request',
          'at least one observation topic is required',
        );
      }
      res.writeHead(200, {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      });
      let unsubscribe = (): void => {};
      const writer = new EventWriter(res, () => unsubscribe());
      unsubscribe = observations.subscribe(topics, (event) =>
        writer.push(event),
      );
      eventWriters.add(writer);
      res.on('close', () => {
        eventWriters.delete(writer);
        writer.close();
      });
      writer.push({
        topic: 'status',
        at: now().toISOString(),
        data: { subscribed: topics } as unknown as JsonValue,
      });
      return;
    }

    throw new RequestError('not_found', `no route for ${method} ${path}`);
  };

  const httpServer = createServer((req, res) => {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      send(res, 400, errorEnvelope('invalid_request', 'malformed request URL'));
      return;
    }
    void handle(req, res, url).catch((error: unknown) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof RequestError) {
        send(res, error.status, errorEnvelope(error.code, error.message));
        return;
      }
      if (error instanceof OperationFailure) {
        const code = operationFailureToIpc(error.code);
        send(res, httpStatusFor(code), errorEnvelope(code, error.message));
        return;
      }
      if (error instanceof RecoveryRequiredError) {
        send(res, 503, errorEnvelope('recovery_required', error.message));
        return;
      }
      send(
        res,
        500,
        errorEnvelope(
          'internal_error',
          redactMessage(error instanceof Error ? error.message : String(error)),
        ),
      );
    });
  });

  return {
    httpServer,
    socketPath: options.socketPath,
    start: () =>
      new Promise<void>((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(options.socketPath, () => {
          httpServer.off('error', reject);
          try {
            // The runtime directory is already 0700; the socket itself is
            // still created 0600 so its mode does not depend on the umask.
            chmodSync(options.socketPath, 0o600);
            resolve();
          } catch (error) {
            httpServer.close();
            reject(error);
          }
        });
      }),
    close: async () => {
      for (const writer of eventWriters) writer.close();
      eventWriters.clear();
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
        httpServer.closeAllConnections?.();
      });
    },
  };
}
