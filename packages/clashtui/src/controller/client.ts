/**
 * Mihomo controller client (`functions/restful.rs`).
 *
 * Uses the direct HTTP transport, so loopback requests never inherit
 * `HTTP_PROXY` from the environment. Non-2xx responses become one stable
 * `HTTP <code> from <path>` error, matching the Rust client.
 */

import { normalizeController } from './basic-info.js';
import { HttpError, requestRaw, type RawResponse } from './http.js';

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;
const DEFAULT_PAYLOAD = '{"path": "", "payload": ""}';
const DEFAULT_TEST_URL = 'https://www.gstatic.com/generate_204';

export class ControllerError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ControllerError';
  }
}

/** Percent-encode path segments exactly like the Rust `encode_path`. */
export function encodeControllerPath(value: string): string {
  let out = '';
  for (const byte of Buffer.from(value, 'utf8')) {
    const char = String.fromCharCode(byte);
    if (/[A-Za-z0-9._~-]/.test(char)) out += char;
    else out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}

/**
 * mihomo answers `/proxies` with `{proxies: {…}}`; a few cores and every fake in
 * the tests hand back the flat map. Internal consumers always need the map, so
 * unwrap once here instead of at each call site.
 */
export function unwrapProxyMap(raw: Record<string, unknown>): Record<string, unknown> {
  const inner = raw['proxies'];
  if (typeof inner !== 'object' || inner === null || Array.isArray(inner)) return raw;
  return inner as Record<string, unknown>;
}

export interface ControllerOptions {
  readonly baseUrl: string;
  readonly secret?: string;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}

export class ControllerClient {
  private readonly baseUrl: string;
  private readonly secret: string | undefined;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;

  constructor(options: ControllerOptions) {
    this.baseUrl = normalizeController(options.baseUrl);
    this.secret = options.secret;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  }

  private async request(
    method: string,
    subUrl: string,
    payload?: string | Record<string, unknown>,
    timeoutMs: number = this.timeoutMs,
  ): Promise<RawResponse> {
    const body =
      payload === undefined
        ? undefined
        : typeof payload === 'string'
          ? payload
          : JSON.stringify(payload);
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.secret !== undefined) {
      headers['Authorization'] = `Bearer ${this.secret}`;
    }

    let response: RawResponse;
    try {
      response = await requestRaw({
        url: `${this.baseUrl}${subUrl}`,
        method,
        headers,
        ...(body === undefined ? {} : { body }),
        timeoutMs,
        maxBytes: this.maxBytes,
      });
    } catch (error) {
      if (error instanceof HttpError) {
        throw new ControllerError(error.message, { cause: error });
      }
      throw new ControllerError(
        error instanceof Error ? error.message : String(error),
        { cause: error },
      );
    }

    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw new ControllerError(
        `HTTP ${response.statusCode} from ${subUrl.split('?')[0] ?? subUrl}`,
      );
    }
    return response;
  }

  private async requestJson(
    method: string,
    subUrl: string,
    payload?: string | Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<unknown> {
    const response = await this.request(method, subUrl, payload, timeoutMs);
    try {
      return JSON.parse(response.body.toString('utf8'));
    } catch (error) {
      throw new ControllerError(
        `Failed to parse ${subUrl.split('?')[0] ?? subUrl} response: ${
          error instanceof Error ? error.message : String(error)
        }`,
        { cause: error },
      );
    }
  }

  /** GET /connections */
  async connections(): Promise<{
    readonly downloadTotal: number;
    readonly uploadTotal: number;
    readonly connections: number;
  }> {
    const value = await this.requestJson('GET', '/connections');
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new ControllerError('GET /connections did not return an object');
    }
    const record = value as Record<string, unknown>;
    const count = (key: string): number => {
      const raw = record[key];
      return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : 0;
    };
    const open = Array.isArray(record['connections'])
      ? record['connections'].length
      : 0;
    return {
      downloadTotal: count('downloadTotal'),
      uploadTotal: count('uploadTotal'),
      connections: open,
    };
  }

  /** GET /version */
  async version(): Promise<string> {
    return (await this.request('GET', '/version')).body.toString('utf8');
  }

  /** GET /configs */
  async fetchConfigs(): Promise<Record<string, unknown>> {
    const value = await this.requestJson('GET', '/configs');
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new ControllerError('GET /configs did not return an object');
    }
    return value as Record<string, unknown>;
  }

  /** Current runtime mode (`Rule`/`Global`/`Direct`). */
  async getMode(): Promise<string> {
    const config = await this.fetchConfigs();
    const mode = config['mode'];
    if (typeof mode !== 'string') {
      throw new ControllerError('GET /configs has no string mode field');
    }
    return mode;
  }

  /** POST /cache/fakeip/flush */
  async flushFakeIpCache(): Promise<void> {
    await this.request('POST', '/cache/fakeip/flush');
  }

  /** POST /cache/dns/flush */
  async flushDnsCache(): Promise<void> {
    await this.request('POST', '/cache/dns/flush');
  }

  /** POST /configs/geo */
  async updateGeo(): Promise<void> {
    await this.request('POST', '/configs/geo');
  }

  /** PUT /configs?force=true (reload a config file) */
  async reload(path: string): Promise<string> {
    return (
      await this.request('PUT', '/configs?force=true', { path, payload: '' })
    ).body.toString('utf8');
  }

  /** PATCH /configs */
  async patchConfigs(payload: string | Record<string, unknown>): Promise<string> {
    return (await this.request('PATCH', '/configs', payload)).body.toString('utf8');
  }

  /** Set the runtime mode without persisting it to the live config. */
  async setMode(mode: 'Rule' | 'Global' | 'Direct'): Promise<void> {
    await this.patchConfigs({ mode });
  }

  /** POST /restart (soft restart). */
  async restart(payload = DEFAULT_PAYLOAD): Promise<void> {
    await this.request('POST', '/restart', payload);
  }

  /** GET /proxies */
  async getProxies(): Promise<Record<string, unknown>> {
    const value = await this.requestJson('GET', '/proxies');
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new ControllerError('GET /proxies did not return an object');
    }
    return value as Record<string, unknown>;
  }

  /** GET /providers/proxies (best effort; older cores may 404). */
  async getProviders(): Promise<Record<string, unknown> | undefined> {
    try {
      const value = await this.requestJson('GET', '/providers/proxies');
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return undefined;
      }
      return value as Record<string, unknown>;
    } catch {
      return undefined;
    }
  }

  /** PUT /proxies/<group> {name} */
  async selectProxy(group: string, node: string): Promise<void> {
    await this.request(
      'PUT',
      `/proxies/${encodeControllerPath(group)}`,
      { name: node },
    );
  }

  /** GET /connections */
  async getConnections(): Promise<Record<string, unknown>> {
    const value = await this.requestJson('GET', '/connections');
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new ControllerError('GET /connections did not return an object');
    }
    return value as Record<string, unknown>;
  }

  /** DELETE /connections */
  async closeConnections(): Promise<void> {
    await this.request('DELETE', '/connections');
  }

  /** DELETE /connections/<id> */
  async closeConnection(id: string): Promise<void> {
    await this.request('DELETE', `/connections/${encodeControllerPath(id)}`);
  }

  /** Base URL and secret for the `/logs` WebSocket handshake. */
  streamTarget(): { baseUrl: string; secret?: string } {
    return {
      baseUrl: this.baseUrl,
      ...(this.secret === undefined ? {} : { secret: this.secret }),
    };
  }

  /** GET /proxies/<name>/delay?url=…&timeout=… */
  async testProxyDelay(name: string, timeoutMs = 5_000): Promise<number | undefined> {
    const value = await this.requestJson(
      'GET',
      `/proxies/${encodeControllerPath(name)}/delay?url=${encodeURIComponent(
        DEFAULT_TEST_URL,
      )}&timeout=${timeoutMs}`,
    );
    if (typeof value !== 'object' || value === null) return undefined;
    const delay = (value as Record<string, unknown>)['delay'];
    if (typeof delay === 'number') return delay;
    if (typeof delay === 'string' && delay.trim() !== '') {
      const parsed = Number(delay);
      return Number.isFinite(parsed) ? parsed : undefined;
    }
    return undefined;
  }

  /** GET /group/<name>/delay?url=…&timeout=… */
  async testGroupDelay(
    name: string,
    timeoutMs = 5_000,
  ): Promise<Record<string, number>> {
    // Every member is probed in parallel with `timeoutMs` each; the request
    // itself must outlive one probe plus scheduling, or a large group times out
    // at the transport layer before the controller answers.
    const value = await this.requestJson(
      'GET',
      `/group/${encodeControllerPath(name)}/delay?url=${encodeURIComponent(
        DEFAULT_TEST_URL,
      )}&timeout=${timeoutMs}`,
      undefined,
      timeoutMs + 25_000,
    );
    const result: Record<string, number> = {};
    if (typeof value === 'object' && value !== null) {
      for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
        const delay =
          typeof raw === 'number'
            ? raw
            : typeof raw === 'string' && raw.trim() !== ''
              ? Number(raw)
              : NaN;
        if (Number.isFinite(delay)) result[key] = delay;
      }
    }
    return result;
  }
}
