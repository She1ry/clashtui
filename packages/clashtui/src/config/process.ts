/**
 * Shell-free, bounded subprocess runner.
 *
 * Ported from `extensions::process` and the command helper:
 *
 *  - no shell is ever used; the program and every argument are separate array
 *    elements;
 *  - stdout/stderr are drained concurrently while keeping at most the byte
 *    caps (a chatty child never blocks on a full pipe);
 *  - the child gets its own POSIX process group, so a timeout or abort kills
 *    grandchildren that inherited the pipes; the direct child is always
 *    reaped;
 *  - captured output is available raw to internal callers, and as redacted
 *    text for logs/errors. Raw child output is only attached to diagnostics
 *    when `CLASHTUI_DIAGNOSTIC` is set, matching the Rust helper.
 */

import { spawn } from 'node:child_process';
import type { ChildProcess, StdioOptions } from 'node:child_process';

/** Default timeout for short child processes (validation/pre-check). */
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_STDOUT = 1024 * 1024;
const DEFAULT_MAX_STDERR = 1024 * 1024;
/** Time to wait for pipes to close after the direct child exited. */
const READER_CLOSE_TIMEOUT_MS = 2_000;

/** Request for `runProcess`. */
export interface ProcessRequest {
  readonly program: string;
  readonly args: readonly string[];
  /** Bytes written to stdin; omitted means stdin is /dev/null. */
  readonly stdin?: string | Uint8Array;
  readonly timeoutMs?: number;
  readonly maxStdoutBytes?: number;
  readonly maxStderrBytes?: number;
  readonly cwd?: string;
  /** Merged over the parent environment; `undefined` removes a variable. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Values replaced by `[REDACTED]` in the redacted text fields. */
  readonly secrets?: readonly string[];
}

/** Result of a child process (spawn success, any exit status). */
export interface ProcessResult {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: Buffer;
  readonly stderr: Buffer;
  readonly stdoutExceeded: boolean;
  readonly stderrExceeded: boolean;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
  readonly durationMs: number;
  readonly redactedStdout: string;
  readonly redactedStderr: string;
}

/** Spawn failure (the process never started). */
export class ProcessError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ProcessError';
  }
}

interface Collector {
  push: (chunk: Buffer) => void;
  result: () => { buffer: Buffer; exceeded: boolean };
  discard: () => void;
}

function collector(cap: number): Collector {
  const chunks: Buffer[] = [];
  let kept = 0;
  let total = 0;
  return {
    push(chunk) {
      total += chunk.length;
      if (kept < cap) {
        const take = Math.min(cap - kept, chunk.length);
        if (take > 0) {
          chunks.push(chunk.subarray(0, take));
          kept += take;
        }
      }
    },
    result() {
      return { buffer: Buffer.concat(chunks), exceeded: total > cap };
    },
    discard() {
      chunks.length = 0;
      kept = 0;
    },
  };
}

function waitForClose(stream: NodeJS.ReadableStream & { closed?: boolean }): Promise<void> {
  if (stream.closed === true) return Promise.resolve();
  return new Promise((resolve) => {
    const done = (): void => {
      stream.removeListener('close', done);
      stream.removeListener('error', done);
      resolve();
    };
    stream.once('close', done);
    stream.once('error', done);
  });
}

function mergedEnvironment(
  extra: Readonly<Record<string, string | undefined>> | undefined,
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { ...process.env };
  if (extra === undefined) return environment;
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete environment[key];
    else environment[key] = value;
  }
  return environment;
}

function killTree(child: ChildProcess): void {
  if (process.platform !== 'win32' && child.pid !== undefined) {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // The group may already be gone.
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // Already exited.
  }
}

function sleeps(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const URL_USERINFO = /\b((?:https?|socks5?|hysteria2?|tuic|anytls):\/\/)[^\s/@:]+(?::[^\s/@]*)?@/gi;
const QUERY_SECRET =
  /([?&](?:token|access_token|api_key|apikey|key|secret|password|passwd|auth|signature|sig)=)[^&#\s]*/gi;
const AUTHORIZATION_HEADER =
  /((?:proxy-)?authorization:\s*(?:bearer|basic)\s+)[^\s]+/gi;
const JSON_SECRET =
  /(["'](?:token|access_token|api_key|apikey|secret|password|passwd)["']\s*:\s*["'])[^"']*/gi;
const PLAIN_SECRET =
  /(\b(?:token|secret|password|passwd|uuid|psk)\s*[:=]\s*)([^\s,;]+)/gi;

/**
 * Redact known secrets and common credential shapes from text.
 *
 * This is a display/summary helper, not a guarantee: callers should pass the
 * exact sensitive values they know about (subscription URLs, tokens). Raw
 * buffers remain available for internal parsing.
 */
export function redactSecrets(
  text: string,
  secrets: readonly string[] = [],
): string {
  let out = text;
  const unique = [...new Set(secrets.filter((secret) => secret.length > 0))].sort(
    (a, b) => b.length - a.length,
  );
  for (const secret of unique) {
    out = out.split(secret).join('[REDACTED]');
  }
  out = out
    .replace(URL_USERINFO, '$1[REDACTED]@')
    .replace(QUERY_SECRET, '$1[REDACTED]')
    .replace(AUTHORIZATION_HEADER, '$1[REDACTED]')
    .replace(JSON_SECRET, '$1[REDACTED]')
    .replace(PLAIN_SECRET, '$1[REDACTED]');
  return out;
}

/**
 * Run a child process and capture bounded output.
 *
 * Resolves for any exit status (including timeout/cancellation); rejects only
 * when the process cannot be started.
 */
export function runProcess(
  request: ProcessRequest,
  options: { readonly signal?: AbortSignal } = {},
): Promise<ProcessResult> {
  const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxStdout = request.maxStdoutBytes ?? DEFAULT_MAX_STDOUT;
  const maxStderr = request.maxStderrBytes ?? DEFAULT_MAX_STDERR;

  return new Promise((resolve, reject) => {
    const stdio: StdioOptions = [
      request.stdin === undefined ? 'ignore' : 'pipe',
      'pipe',
      'pipe',
    ];

    let child: ChildProcess;
    try {
      child = spawn(request.program, [...request.args], {
        shell: false,
        cwd: request.cwd,
        env: mergedEnvironment(request.env),
        stdio,
        // A dedicated process group lets us kill the whole tree.
        detached: process.platform !== 'win32',
      });
    } catch (error) {
      reject(
        new ProcessError(
          `Failed to start ${request.program}: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        ),
      );
      return;
    }

    const startedAt = Date.now();
    const outCollector = collector(maxStdout);
    const errCollector = collector(maxStderr);
    const stdout = child.stdout;
    const stderr = child.stderr;
    if (stdout === null || stderr === null) {
      reject(
        new ProcessError(
          `internal: ${request.program} was not spawned with piped stdout/stderr`,
        ),
      );
      return;
    }
    stdout.on('data', (chunk: Buffer) => outCollector.push(chunk));
    stderr.on('data', (chunk: Buffer) => errCollector.push(chunk));

    let timedOut = false;
    let cancelled = false;
    let exited = false;
    let spawnError: Error | undefined;

    const exitPromise = new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
    }>((resolveExit) => {
      child.once('exit', (code, signal) => {
        exited = true;
        resolveExit({ code, signal });
      });
    });

    const errorPromise = new Promise<never>((_, rejectError) => {
      child.once('error', (error) => {
        spawnError = error;
        rejectError(error);
      });
    });

    const timer = setTimeout(() => {
      if (exited) return;
      timedOut = true;
      killTree(child);
    }, timeoutMs);

    const onAbort = (): void => {
      if (exited) return;
      cancelled = true;
      killTree(child);
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    if (options.signal?.aborted === true) onAbort();

    if (request.stdin !== undefined && child.stdin !== null) {
      // Writing asynchronously; a child that does not read must not block us.
      child.stdin.on('error', () => {
        // EPIPE after exit is expected.
      });
      child.stdin.end(
        typeof request.stdin === 'string'
          ? Buffer.from(request.stdin, 'utf8')
          : request.stdin,
      );
    }

    exitPromise
      .then(async ({ code, signal }) => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);

        const readersClosed = await Promise.race([
          Promise.all([waitForClose(stdout), waitForClose(stderr)]).then(
            () => true,
          ),
          sleeps(READER_CLOSE_TIMEOUT_MS).then(() => false),
        ]);

        let stdoutExceeded = false;
        let stderrExceeded = false;
        let outResult = outCollector.result();
        let errResult = errCollector.result();
        if (!readersClosed) {
          // A detached grandchild can keep the pipes open; do not let it make
          // the capture unbounded. Discard partial bytes like the Rust runner.
          stdout.destroy();
          stderr.destroy();
          outCollector.discard();
          errCollector.discard();
          outResult = { buffer: Buffer.alloc(0), exceeded: true };
          errResult = { buffer: Buffer.alloc(0), exceeded: true };
          stdoutExceeded = true;
          stderrExceeded = true;
        } else {
          stdoutExceeded = outResult.exceeded;
          stderrExceeded = errResult.exceeded;
        }

        resolve({
          exitCode: code,
          signal,
          stdout: outResult.buffer,
          stderr: errResult.buffer,
          stdoutExceeded,
          stderrExceeded,
          timedOut,
          cancelled,
          durationMs: Date.now() - startedAt,
          redactedStdout: redactSecrets(
            outResult.buffer.toString('utf8'),
            request.secrets,
          ),
          redactedStderr: redactSecrets(
            errResult.buffer.toString('utf8'),
            request.secrets,
          ),
        });
      })
      .catch((error: unknown) => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        reject(
          new ProcessError(
            `Failed while waiting for ${request.program}: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          ),
        );
      });

    errorPromise.catch((error: unknown) => {
      if (spawnError === undefined) return;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      reject(
        new ProcessError(
          `Failed to start ${request.program}: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        ),
      );
    });
  });
}

/**
 * Rust-compatible diagnostic suffix.
 *
 * Raw child output is only included when `CLASHTUI_DIAGNOSTIC` is set, and is
 * redacted before display. Without the variable this returns an empty string.
 */
export function processDiagnostic(
  result: ProcessResult,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string {
  if (environment['CLASHTUI_DIAGNOSTIC'] === undefined) return '';
  return `\nstdout:\n${result.redactedStdout}\nstderr:\n${result.redactedStderr}`;
}
