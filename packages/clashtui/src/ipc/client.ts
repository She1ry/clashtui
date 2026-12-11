/**
 * IPC v1 client.
 *
 * Failure discipline: a missing socket, a refused connection or a timeout
 * raises a transport error. The client never retries a mutation with a new
 * operation ID and never falls back to direct state-file writes.
 */

import { request } from 'node:http';
import type { IncomingMessage } from 'node:http';

import {
  PROTOCOL_VERSION,
  ProtocolFormatError,
  parseEnvelope,
  type ClientErrorCode,
  type Handshake,
  type IpcEnvelope,
  type IpcErrorCode,
} from './protocol.js';

export class IpcClientError extends Error {
  readonly code: ClientErrorCode;
  readonly status: number | undefined;

  constructor(
    code: ClientErrorCode,
    message: string,
    status?: number,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'IpcClientError';
    this.code = code;
    this.status = status;
  }
}

export interface IpcClientOptions {
  readonly socketPath: string;
  readonly token: string;
  /** Per-request timeout; defaults to 30 s. Waits may override it. */
  readonly timeoutMs?: number;
  /** Expected protocol major; a mismatch fails the handshake. */
  readonly protocol?: number;
}

interface RawResponse {
  readonly status: number;
  readonly text: string;
}

function transportError(
  error: unknown,
  socketPath: string,
): IpcClientError {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ECONNREFUSED' || code === 'ENOENT' || code === 'ENOTDIR') {
    return new IpcClientError(
      'daemon_unavailable',
      `clashtui daemon is not reachable at ${socketPath}; start it explicitly (no disk-write fallback)`,
      undefined,
      { cause: error },
    );
  }
  return new IpcClientError(
    'daemon_unavailable',
    `failed to reach the clashtui daemon at ${socketPath}: ${error instanceof Error ? error.message : String(error)}`,
    undefined,
    { cause: error },
  );
}

export class IpcClient {
  private readonly socketPath: string;
  private readonly token: string;
  private readonly timeoutMs: number;
  private readonly expectedProtocol: number;

  constructor(options: IpcClientOptions) {
    if (options.token.trim() === '') {
      throw new IpcClientError('unauthorized', 'IPC token must not be empty');
    }
    this.socketPath = options.socketPath;
    this.token = options.token;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.expectedProtocol = options.protocol ?? PROTOCOL_VERSION;
  }

  private async send(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: unknown,
    timeoutMs = this.timeoutMs,
  ): Promise<RawResponse> {
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.token}`,
      accept: 'application/json',
      connection: 'close',
    };
    if (payload !== null) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(Buffer.byteLength(payload, 'utf8'));
    }
    return new Promise<RawResponse>((resolve, reject) => {
      const req = request(
        {
          socketPath: this.socketPath,
          path,
          method,
          headers,
          timeout: timeoutMs,
        },
        (res: IncomingMessage) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              text: Buffer.concat(chunks).toString('utf8'),
            }),
          );
          res.on('error', (error) =>
            reject(transportError(error, this.socketPath)),
          );
        },
      );
      req.on('timeout', () => {
        req.destroy(
          new IpcClientError(
            'ipc_timeout',
            `IPC ${method} ${path} timed out after ${String(timeoutMs)}ms; the outcome is unknown, query the operation ID instead of retrying the mutation`,
          ),
        );
      });
      req.on('error', (error) => {
        if (error instanceof IpcClientError) reject(error);
        else reject(transportError(error, this.socketPath));
      });
      req.end(payload ?? undefined);
    });
  }

  private decode<T>(response: RawResponse, path: string): T {
    let value: unknown;
    try {
      value = JSON.parse(response.text);
    } catch (error) {
      throw new IpcClientError(
        'invalid_response',
        `IPC ${path} returned non-JSON (status ${String(response.status)})`,
        response.status,
        { cause: error },
      );
    }
    let envelope: IpcEnvelope;
    try {
      envelope = parseEnvelope(value);
    } catch (error) {
      if (error instanceof ProtocolFormatError) {
        throw new IpcClientError('invalid_response', error.message, response.status, {
          cause: error,
        });
      }
      throw error;
    }
    if (!envelope.ok) {
      throw new IpcClientError(
        envelope.error?.code ?? 'internal_error',
        envelope.error?.message ?? 'daemon reported an error without details',
        response.status,
      );
    }
    return (envelope.data ?? null) as T;
  }

  /** Generic authenticated request for application routes (v2 CLI). */
  async request<T = unknown>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<T> {
    const response = await this.send(method, path, body);
    return this.decode<T>(response, path);
  }

  async handshake(): Promise<Handshake> {
    const response = await this.send('GET', '/v1/handshake');
    if (response.status === 200) {
      const handshake = this.decode<Handshake>(response, '/v1/handshake');
      if (handshake.protocol !== this.expectedProtocol) {
        throw new IpcClientError(
          'protocol_mismatch',
          `daemon speaks protocol ${String(handshake.protocol)}, client expects ${String(this.expectedProtocol)}`,
          response.status,
        );
      }
      return handshake;
    }
    this.decode<never>(response, '/v1/handshake');
    throw new IpcClientError('invalid_response', 'unexpected handshake status');
  }

  async status<T = unknown>(): Promise<T> {
    const response = await this.send('GET', '/v1/status');
    return this.decode<T>(response, '/v1/status');
  }

  async submit(input: {
    readonly operationId: string;
    readonly kind: string;
    readonly params: unknown;
    readonly expectedRevision: number | null;
    readonly subject?: string | null;
  }): Promise<unknown> {
    const response = await this.send('POST', '/v1/operations', input);
    return this.decode(response, '/v1/operations');
  }

  async listOperations(options: {
    readonly limit?: number;
    readonly cursor?: string;
    readonly state?: string;
  } = {}): Promise<unknown> {
    const query = new URLSearchParams();
    if (options.limit !== undefined) query.set('limit', String(options.limit));
    if (options.cursor !== undefined) query.set('cursor', options.cursor);
    if (options.state !== undefined) query.set('state', options.state);
    const suffix = query.toString() === '' ? '' : `?${query.toString()}`;
    const response = await this.send('GET', `/v1/operations${suffix}`);
    return this.decode(response, '/v1/operations');
  }

  async getOperation(
    operationId: string,
    options: { readonly waitMs?: number } = {},
  ): Promise<unknown> {
    const suffix =
      options.waitMs === undefined ? '' : `?wait=${String(options.waitMs)}`;
    const response = await this.send(
      'GET',
      `/v1/operations/${encodeURIComponent(operationId)}${suffix}`,
      undefined,
      (options.waitMs ?? 0) + this.timeoutMs,
    );
    return this.decode(response, '/v1/operations/:id');
  }

  async waitOperation(
    operationId: string,
    timeoutMs = 30_000,
  ): Promise<unknown> {
    return this.getOperation(operationId, { waitMs: timeoutMs });
  }

  async cancelOperation(operationId: string): Promise<unknown> {
    const response = await this.send(
      'POST',
      `/v1/operations/${encodeURIComponent(operationId)}/cancel`,
      {},
    );
    return this.decode(response, '/v1/operations/:id/cancel');
  }

  /** Open the observation stream; yields one parsed event per line. */
  async *events(
    topics: readonly string[],
    options: { readonly signal?: AbortSignal } = {},
  ): AsyncGenerator<Record<string, unknown>> {
    const query = new URLSearchParams();
    if (topics.length > 0) query.set('topics', topics.join(','));
    const path = `/v1/events${query.toString() === '' ? '' : `?${query.toString()}`}`;
    const res = await this.openEventResponse(path, options.signal);

    const queue: string[] = [];
    let pending = '';
    let done = false;
    let failure: Error | undefined;
    let wake: (() => void) | undefined;
    const notify = (): void => {
      const resolve = wake;
      wake = undefined;
      resolve?.();
    };

    res.setEncoding('utf8');
    res.on('data', (chunk: string) => {
      pending += chunk;
      for (;;) {
        const index = pending.indexOf('\n');
        if (index === -1) break;
        const line = pending.slice(0, index).trim();
        pending = pending.slice(index + 1);
        if (line !== '') queue.push(line);
      }
      notify();
    });
    res.on('end', () => {
      if (pending.trim() !== '') queue.push(pending.trim());
      done = true;
      notify();
    });
    res.on('error', (error) => {
      failure = transportError(error, this.socketPath);
      done = true;
      notify();
    });
    if (options.signal !== undefined) {
      const abort = (): void => {
        res.destroy();
        failure = new IpcClientError(
          'daemon_unavailable',
          'observation stream aborted',
        );
        done = true;
        notify();
      };
      if (options.signal.aborted) {
        abort();
      } else {
        options.signal.addEventListener('abort', abort, { once: true });
      }
    }

    for (;;) {
      const line = queue.shift();
      if (line !== undefined) {
        try {
          yield JSON.parse(line) as Record<string, unknown>;
        } catch (error) {
          throw new IpcClientError(
            'invalid_response',
            'observation stream sent a non-JSON line',
            undefined,
            { cause: error },
          );
        }
        continue;
      }
      if (failure !== undefined) throw failure;
      if (done) return;
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
  }

  private openEventResponse(
    path: string,
    signal?: AbortSignal,
  ): Promise<IncomingMessage> {
    return new Promise<IncomingMessage>((resolve, reject) => {
      const req = request(
        {
          socketPath: this.socketPath,
          path,
          method: 'GET',
          headers: {
            authorization: `Bearer ${this.token}`,
            accept: 'application/x-ndjson',
            connection: 'keep-alive',
          },
          timeout: 0,
        },
        (res) => {
          if (res.statusCode === 200) {
            resolve(res);
            return;
          }
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            const response = {
              status: res.statusCode ?? 0,
              text: Buffer.concat(chunks).toString('utf8'),
            };
            try {
              this.decode(response, path);
              reject(
                new IpcClientError(
                  'invalid_response',
                  'event stream was refused without an error envelope',
                  response.status,
                ),
              );
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      if (signal !== undefined) {
        if (signal.aborted) {
          req.destroy();
          reject(new IpcClientError('daemon_unavailable', 'observation stream aborted'));
          return;
        }
        signal.addEventListener(
          'abort',
          () => {
            req.destroy();
            reject(
              new IpcClientError('daemon_unavailable', 'observation stream aborted'),
            );
          },
          { once: true },
        );
      }
      req.on('error', (error) => {
        if (error instanceof IpcClientError) reject(error);
        else reject(transportError(error, this.socketPath));
      });
      req.end();
    });
  }
}

/** Type helper for callers that want the numeric status. */
export type { IpcErrorCode };
