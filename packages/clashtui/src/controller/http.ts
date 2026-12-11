/**
 * Minimal direct HTTP client for loopback controllers and subscriptions.
 *
 * `node:http`/`node:https` never consult `HTTP_PROXY` on their own, so a local
 * `/configs` reload can never be sent to an unrelated proxy. When
 * `with_proxy` is requested, an explicit proxy URL is used instead.
 */

import * as http from 'node:http';
import * as https from 'node:https';
import * as tls from 'node:tls';
import { URL } from 'node:url';

export class HttpError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'HttpError';
  }
}

export interface RawRequest {
  readonly url: string;
  readonly method: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  /** Explicit HTTP proxy URL; omitted means a direct connection. */
  readonly proxy?: string;
  /** Local test controllers may use a self-signed certificate. */
  readonly rejectUnauthorized?: boolean;
  /** Error text when the body exceeds `maxBytes`. */
  readonly maxBytesMessage?: string;
}

export interface RawResponse {
  readonly statusCode: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: Buffer;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;

function collect(
  response: http.IncomingMessage,
  maxBytes: number,
  message: string,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    response.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        response.destroy(new HttpError(message));
        return;
      }
      chunks.push(chunk);
    });
    response.on('end', () => resolve(Buffer.concat(chunks)));
    response.on('error', reject);
  });
}

function bodyBuffer(body: RawRequest['body']): Buffer | undefined {
  if (body === undefined) return undefined;
  return typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body);
}

function directRequest(
  request: RawRequest,
  maxBytes: number,
  timeoutMs: number,
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(request.url);
    } catch (error) {
      reject(new HttpError(`bad URL: ${String(error)}`, { cause: error }));
      return;
    }
    const transport = parsed.protocol === 'https:' ? https : http;
    const body = bodyBuffer(request.body);
    const headers: Record<string, string> = { ...request.headers };
    if (body !== undefined) headers['Content-Length'] = String(body.length);

    const req = transport.request(
      parsed,
      {
        method: request.method,
        headers,
        ...(parsed.protocol === 'https:'
          ? { rejectUnauthorized: request.rejectUnauthorized ?? true }
          : {}),
      },
      (response) => {
        collect(response, maxBytes, request.maxBytesMessage ?? 'controller response exceeds the 16 MiB limit')
          .then((buffer) =>
            resolve({
              statusCode: response.statusCode ?? 0,
              headers: response.headers,
              body: buffer,
            }),
          )
          .catch(reject);
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new HttpError(`request timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function httpProxyRequest(
  request: RawRequest,
  proxy: URL,
  maxBytes: number,
  timeoutMs: number,
): Promise<RawResponse> {
  const target = new URL(request.url);
  if (target.protocol !== 'http:') {
    return httpsProxyRequest(request, proxy, maxBytes, timeoutMs);
  }

  return new Promise((resolve, reject) => {
    const body = bodyBuffer(request.body);
    const headers: Record<string, string> = {
      ...request.headers,
      Host: target.host,
    };
    if (body !== undefined) headers['Content-Length'] = String(body.length);

    const req = http.request(
      {
        host: proxy.hostname,
        port: proxy.port === '' ? 80 : Number(proxy.port),
        method: request.method,
        path: target.href,
        headers,
      },
      (response) => {
        collect(response, maxBytes, request.maxBytesMessage ?? 'controller response exceeds the 16 MiB limit')
          .then((buffer) =>
            resolve({
              statusCode: response.statusCode ?? 0,
              headers: response.headers,
              body: buffer,
            }),
          )
          .catch(reject);
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new HttpError(`request timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function httpsProxyRequest(
  request: RawRequest,
  proxy: URL,
  maxBytes: number,
  timeoutMs: number,
): Promise<RawResponse> {
  const target = new URL(request.url);
  const targetPort = target.port === '' ? 443 : Number(target.port);
  const authority = `${target.hostname}:${targetPort}`;

  return new Promise((resolve, reject) => {
    const connect = http.request({
      host: proxy.hostname,
      port: proxy.port === '' ? 80 : Number(proxy.port),
      method: 'CONNECT',
      path: authority,
      headers: { Host: authority },
    });
    connect.setTimeout(timeoutMs, () => {
      connect.destroy(new HttpError(`proxy CONNECT timed out after ${timeoutMs}ms`));
    });
    connect.on('error', reject);
    connect.on('connect', (response, socket) => {
      if (response.statusCode !== 200) {
        socket.destroy();
        reject(
          new HttpError(
            `proxy CONNECT failed with HTTP ${response.statusCode ?? 0}`,
          ),
        );
        return;
      }
      const secureSocket = tls.connect({
        socket,
        servername: target.hostname,
        rejectUnauthorized: request.rejectUnauthorized ?? true,
      });
      secureSocket.once('error', reject);
      secureSocket.once('secureConnect', () => {
        const body = bodyBuffer(request.body);
        const headers: Record<string, string> = { ...request.headers };
        if (body !== undefined) headers['Content-Length'] = String(body.length);
        const req = https.request(
          {
            host: target.hostname,
            port: targetPort,
            method: request.method,
            path: `${target.pathname}${target.search}`,
            headers,
            agent: false,
            createConnection: () => secureSocket,
          },
          (res) => {
            collect(res, maxBytes, request.maxBytesMessage ?? 'controller response exceeds the 16 MiB limit')
              .then((buffer) =>
                resolve({
                  statusCode: res.statusCode ?? 0,
                  headers: res.headers,
                  body: buffer,
                }),
              )
              .catch(reject);
          },
        );
        req.setTimeout(timeoutMs, () => {
          req.destroy(new HttpError(`request timed out after ${timeoutMs}ms`));
        });
        req.on('error', reject);
        if (body !== undefined) req.write(body);
        req.end();
      });
    });
    connect.end();
  });
}

/** Perform one HTTP request (no redirects, no environment proxy). */
export function requestRaw(request: RawRequest): Promise<RawResponse> {
  const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = request.maxBytes ?? DEFAULT_MAX_BYTES;

  if (request.proxy === undefined) {
    return directRequest(request, maxBytes, timeoutMs);
  }

  let proxy: URL;
  try {
    proxy = new URL(request.proxy);
  } catch (error) {
    return Promise.reject(
      new HttpError(`bad proxy URL: ${request.proxy}`, { cause: error }),
    );
  }
  if (proxy.protocol !== 'http:') {
    return Promise.reject(
      new HttpError(
        `unsupported proxy scheme '${proxy.protocol.replace(':', '')}' (only http proxies are supported)`,
      ),
    );
  }
  return httpProxyRequest(request, proxy, maxBytes, timeoutMs);
}
