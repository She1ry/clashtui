/**
 * Read-only candidate validation with `<core> -t`.
 *
 * The candidate is serialized into an isolated private temp directory; the
 * live config, DB, service, snapshots and backups are never touched. This is
 * the same validation entry used by `profile select --plan` and (later) the
 * deploy pre-check.
 */

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { constants as osConstants } from 'node:os';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serializeMihomoProfile } from '../config/profile.js';
import { runProcess } from '../config/process.js';
import { ExtensionError } from './settings.js';

const CHECK_TIMEOUT_MS = 30_000;
const CHECK_MAX_OUTPUT = 256 * 1024;

export interface ValidationOptions {
  readonly binPath: string;
  readonly configDir: string;
  readonly timeoutMs?: number;
  readonly environment?: Readonly<Record<string, string | undefined>>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function duration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms % 1000 === 0) return `${ms / 1000}s`;
  return `${(ms / 1000).toFixed(3).replace(/0+$/, '').replace(/\.$/, '')}s`;
}

function statusText(
  exitCode: number | null,
  signal: NodeJS.Signals | null,
): string {
  if (exitCode !== null) return `exit status: ${exitCode}`;
  const number =
    signal === null ? '?' : (osConstants.signals[signal] ?? '?');
  return `signal: ${number} (${signal ?? 'unknown'})`;
}

/**
 * Validate a Mihomo candidate without writing anything outside the temp dir.
 * Throws `ExtensionError` with the Rust-compatible messages.
 */
export async function validateCandidate(
  candidate: Record<string, unknown>,
  options: ValidationOptions,
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? CHECK_TIMEOUT_MS;
  let directory: string;
  try {
    directory = mkdtempSync(join(tmpdir(), 'clashtui-plan-'));
    chmodSync(directory, 0o700);
  } catch (error) {
    throw new ExtensionError(
      `Failed to create plan temp dir: ${messageOf(error)}`,
      { cause: error },
    );
  }

  const path = join(directory, 'candidate.yaml');
  try {
    writeFileSync(path, serializeMihomoProfile(candidate), { mode: 0o600 });
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw new ExtensionError(
      `Failed to write candidate config: ${messageOf(error)}`,
      { cause: error },
    );
  }

  try {
    await validateCandidateFile(path, { ...options, timeoutMs });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * Validate an already-written candidate file (used by the deploy pre-check,
 * where the transaction owns the temp file).
 */
export async function validateCandidateFile(
  path: string,
  options: ValidationOptions,
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? CHECK_TIMEOUT_MS;
  let result;
  try {
    result = await runProcess({
      program: options.binPath,
      args: ['-t', '-d', options.configDir, '-f', path],
      timeoutMs,
      maxStdoutBytes: CHECK_MAX_OUTPUT,
      maxStderrBytes: CHECK_MAX_OUTPUT,
    });
  } catch (error) {
    throw new ExtensionError(
      `Failed to run \`mihomo -t\` (${options.binPath}). Is the binary present and executable?`,
      { cause: error },
    );
  }

  if (result.timedOut) {
    throw new ExtensionError(
      `\`mihomo -t\` timed out after ${duration(timeoutMs)}`,
    );
  }
  if (result.exitCode !== 0) {
    const status = statusText(result.exitCode, result.signal);
    const environment = options.environment ?? process.env;
    if (environment['CLASHTUI_DIAGNOSTIC'] !== undefined) {
      let details = result.redactedStdout;
      const stderr = result.redactedStderr;
      if (stderr.trim() !== '') {
        details += `${details === '' ? '' : '\n'}${stderr}`;
      }
      throw new ExtensionError(
        `\`mihomo -t\` rejected the candidate config (${status}):\n${details.trim()}`,
      );
    }
    throw new ExtensionError(
      `\`mihomo -t\` rejected the candidate config (${status}); re-run with ` +
        'CLASHTUI_DIAGNOSTIC=1 for details',
    );
  }
}
