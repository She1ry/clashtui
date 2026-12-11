/**
 * Bounded controller log buffer owned by the manager.
 *
 * The TUI never receives the controller secret; this adapter keeps the
 * authenticated `/logs` WebSocket in the daemon and exposes a small snapshot
 * over the same authenticated IPC surface as the other read models.
 */

import { LogStream } from '../controller/websocket.js';

/** The slice of a log stream the buffer depends on; injectable for tests. */
export interface LogStreamLike {
  start(): void;
  stop(): void;
  setLevel(level: string): void;
}

export interface LogStreamOptionsLike {
  readonly controller: string;
  readonly secret?: string;
  readonly level: string;
  readonly onEntry: (text: string) => void;
  readonly onError?: (error: Error) => void;
}

export type LogStreamFactory = (options: LogStreamOptionsLike) => LogStreamLike;

export interface ControllerLogEntry {
  readonly time: string;
  readonly type: string;
  readonly payload: string;
}

function timestamp(): string {
  return new Date().toISOString();
}

function parse(text: string): ControllerLogEntry | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    return {
      time: timestamp(),
      type: typeof record['type'] === 'string' ? record['type'] : 'unknown',
      payload: typeof record['payload'] === 'string' ? record['payload'] : '',
    };
  } catch {
    return undefined;
  }
}

export class ControllerLogBuffer {
  private readonly controller: string;
  private readonly secret: string | undefined;
  private readonly capacity: number;
  private readonly createStream: LogStreamFactory;
  private readonly entries: ControllerLogEntry[] = [];
  private stream: LogStreamLike | undefined;
  private level = 'info';
  private lastError: string | null = null;

  constructor(options: {
    readonly controller: string;
    readonly secret?: string;
    readonly capacity?: number;
    readonly createStream?: LogStreamFactory;
  }) {
    this.controller = options.controller;
    this.secret = options.secret;
    this.capacity = options.capacity ?? 300;
    this.createStream =
      options.createStream ?? ((stream) => new LogStream(stream as never));
  }

  private ensureStarted(): void {
    if (this.stream !== undefined) return;
    this.stream = this.createStream({
      controller: this.controller,
      ...(this.secret === undefined ? {} : { secret: this.secret }),
      level: this.level,
      onEntry: (text) => {
        // A delivered line proves the stream is healthy again.
        this.lastError = null;
        const entry = parse(text);
        if (entry === undefined) return;
        this.entries.push(entry);
        if (this.entries.length > this.capacity) this.entries.shift();
      },
      onError: (error) => {
        this.lastError = error instanceof Error ? error.message : String(error);
      },
    });
    this.stream.start();
  }

  snapshot(limit = 200, filter = ''): readonly ControllerLogEntry[] {
    this.ensureStarted();
    const bounded = Math.max(1, Math.min(300, Math.floor(limit)));
    const needle = filter.toLowerCase();
    return this.entries
      .filter((entry) => needle === '' || `${entry.type} ${entry.payload}`.toLowerCase().includes(needle))
      .slice(-bounded);
  }

  /**
   * Why the controller log stream is currently broken, if it is. Callers must
   * report this instead of passing the last buffered lines off as live.
   */
  streamError(): string | null {
    return this.lastError;
  }

  clear(): void {
    this.entries.length = 0;
  }

  setLevel(level: string): void {
    this.level = level;
    this.stream?.setLevel(level);
  }

  stop(): void {
    this.stream?.stop();
    this.stream = undefined;
  }
}
