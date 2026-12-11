/**
 * Minimal RFC 6455 WebSocket client for the controller `/logs` endpoint.
 *
 * The runtime's built-in WebSocket cannot send an `Authorization` header, and
 * the Rust implementation deliberately keeps the secret out of the query
 * string. This client performs the HTTP Upgrade itself over `net`/`tls`,
 * supports masked pong frames, fragmented text messages, bounded frame sizes
 * and clean cancellation.
 */

import { createHash, randomBytes } from 'node:crypto';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import * as tls from 'node:tls';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 4 * 1024 * 1024;

export interface WebSocketTarget {
  readonly scheme: 'ws' | 'wss';
  readonly host: string;
  readonly port: number;
  readonly path: string;
}

export function parseWebSocketUrl(raw: string): WebSocketTarget {
  const url = new URL(raw);
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
    throw new Error(`unsupported WebSocket scheme '${url.protocol}'`);
  }
  return {
    scheme: url.protocol === 'wss:' ? 'wss' : 'ws',
    host: url.hostname,
    port: url.port === '' ? (url.protocol === 'wss:' ? 443 : 80) : Number(url.port),
    path: `${url.pathname}${url.search}`,
  };
}

function maskedFrame(opcode: number, payload: Buffer): Buffer {
  const mask = randomBytes(4);
  const header =
    payload.length < 126
      ? Buffer.from([0x80 | opcode, 0x80 | payload.length])
      : payload.length < 65536
        ? Buffer.from([0x80 | opcode, 0x80 | 126, payload.length >> 8, payload.length & 0xff])
        : (() => {
            const out = Buffer.alloc(10);
            out[0] = 0x80 | opcode;
            out[1] = 0x80 | 127;
            out.writeBigUInt64BE(BigInt(payload.length), 2);
            return out;
          })();
  const body = Buffer.alloc(payload.length);
  for (let index = 0; index < payload.length; index += 1) {
    body[index] = payload[index]! ^ mask[index % 4]!;
  }
  return Buffer.concat([header, mask, body]);
}

export interface WebSocketConnectionOptions {
  readonly url: string;
  readonly secret?: string;
  readonly timeoutMs?: number;
}

export class WebSocketConnection {
  private socket: net.Socket | tls.TLSSocket | undefined;
  private buffer = Buffer.alloc(0);
  private fragments: Buffer[] = [];
  private closed = false;
  private readonly target: WebSocketTarget;
  private readonly secret: string | undefined;
  private readonly timeoutMs: number;

  onText: ((text: string) => void) | undefined;
  onClose: (() => void) | undefined;
  onError: ((error: Error) => void) | undefined;

  constructor(options: WebSocketConnectionOptions) {
    this.target = parseWebSocketUrl(options.url);
    this.secret = options.secret;
    this.timeoutMs = options.timeoutMs ?? 5_000;
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const key = randomBytes(16).toString('base64');
      const headers: Record<string, string> = {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': key,
      };
      if (this.secret !== undefined) {
        headers['Authorization'] = `Bearer ${this.secret}`;
      }
      const transport = this.target.scheme === 'wss' ? https : http;
      let settled = false;
      const request = transport.request({
        host: this.target.host,
        port: this.target.port,
        path: this.target.path,
        method: 'GET',
        headers,
        ...(this.target.scheme === 'wss'
          ? { rejectUnauthorized: true, servername: this.target.host }
          : {}),
      });
      const timer = setTimeout(() => {
        request.destroy();
        if (!settled) {
          settled = true;
          reject(new Error('WebSocket handshake timed out'));
        }
      }, this.timeoutMs);
      request.on('upgrade', (response, socket, head) => {
        clearTimeout(timer);
        if (settled) {
          socket.destroy();
          return;
        }
        const accept = response.headers['sec-websocket-accept'];
        const expected = createHash('sha1')
          .update(key + GUID)
          .digest('base64');
        if (accept !== expected) {
          socket.destroy();
          settled = true;
          reject(new Error('WebSocket handshake failed: bad Sec-WebSocket-Accept'));
          return;
        }
        settled = true;
        this.socket = socket;
        socket.on('data', (chunk: Buffer) => this.onData(chunk));
        socket.on('error', (error: Error) => {
          if (!this.closed) this.onError?.(error);
        });
        socket.on('close', () => {
          this.closed = true;
          this.onClose?.();
        });
        if (head.length > 0) this.onData(head);
        resolve();
      });
      request.on('response', (response) => {
        clearTimeout(timer);
        response.resume();
        if (!settled) {
          settled = true;
          reject(new Error(`WebSocket handshake failed: HTTP ${response.statusCode ?? '?'}`));
        }
      });
      request.on('error', (error) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(error);
        } else {
          this.onError?.(error);
        }
      });
      request.end();
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.socket?.write(maskedFrame(0x8, Buffer.alloc(0)));
    } catch {
      // Best effort.
    }
    this.socket?.destroy();
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 2) {
      const first = this.buffer[0]!;
      const second = this.buffer[1]!;
      const fin = (first & 0x80) !== 0;
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let length = second & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        const large = this.buffer.readBigUInt64BE(2);
        if (large > BigInt(MAX_FRAME_BYTES)) {
          this.onError?.(new Error('WebSocket frame exceeds the safety limit'));
          this.close();
          return;
        }
        length = Number(large);
        offset = 10;
      }
      if (length > MAX_FRAME_BYTES) {
        this.onError?.(new Error('WebSocket frame exceeds the safety limit'));
        this.close();
        return;
      }
      const maskBytes = masked ? 4 : 0;
      if (this.buffer.length < offset + maskBytes + length) return;
      let payload = this.buffer.subarray(offset + maskBytes, offset + maskBytes + length);
      if (masked) {
        const mask = this.buffer.subarray(offset, offset + 4);
        const copy = Buffer.alloc(length);
        for (let index = 0; index < length; index += 1) {
          copy[index] = payload[index]! ^ mask[index % 4]!;
        }
        payload = copy;
      }
      this.buffer = this.buffer.subarray(offset + maskBytes + length);

      if (opcode === 0x8) {
        this.close();
        return;
      }
      if (opcode === 0x9) {
        this.socket?.write(maskedFrame(0xa, payload));
        continue;
      }
      if (opcode === 0xa) continue;
      if (opcode === 0x0 || opcode === 0x1) {
        this.fragments.push(payload);
        if (fin) {
          const text = Buffer.concat(this.fragments).toString('utf8');
          this.fragments = [];
          this.onText?.(text);
        }
        continue;
      }
      // Binary or reserved opcode: ignore; logs are text.
    }
  }
}

export interface LogStreamOptions {
  readonly controller: string;
  readonly secret?: string;
  readonly level: string;
  readonly onEntry: (text: string) => void;
  readonly onError?: (error: Error) => void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Reconnecting `/logs` client with a level change hook. */
export class LogStream {
  private readonly options: LogStreamOptions;
  private level: string;
  private stopped = false;
  private connection: WebSocketConnection | undefined;

  constructor(options: LogStreamOptions) {
    this.options = options;
    this.level = options.level;
  }

  start(): void {
    this.stopped = false;
    void this.loop();
  }

  stop(): void {
    this.stopped = true;
    this.connection?.close();
    this.connection = undefined;
  }

  setLevel(level: string): void {
    if (level === this.level) return;
    this.level = level;
    this.connection?.close();
    this.connection = undefined;
  }

  private url(): string {
    const base = this.options.controller.replace(/\/+$/, '');
    const ws = base.startsWith('https://')
      ? `wss://${base.slice('https://'.length)}`
      : base.startsWith('http://')
        ? `ws://${base.slice('http://'.length)}`
        : `ws://${base}`;
    return `${ws}/logs?level=${encodeURIComponent(this.level)}`;
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      const connection = new WebSocketConnection({
        url: this.url(),
        ...(this.options.secret === undefined ? {} : { secret: this.options.secret }),
      });
      this.connection = connection;
      connection.onText = (text) => this.options.onEntry(text);
      connection.onError = (error) => this.options.onError?.(error);
      connection.onClose = () => {
        if (this.connection === connection) this.connection = undefined;
      };
      try {
        await connection.connect();
      } catch (error) {
        if (!this.stopped) {
          this.options.onError?.(
            error instanceof Error ? error : new Error(String(error)),
          );
        }
      }
      while (!this.stopped && this.connection === connection) {
        await sleep(250);
        if (connection === this.connection && this.stopped) break;
      }
      if (this.connection === connection) this.connection = undefined;
      connection.close();
      if (!this.stopped) await sleep(2_000);
    }
  }
}
