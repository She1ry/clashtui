/**
 * Optional `.mjs` override hook (protocol v1).
 *
 * The script receives the full candidate as JSON on stdin and must return
 * exactly one `{schemaVersion: 1, config: {...}}` JSON object on stdout.
 * stdout is data only; diagnostics go to stderr.
 */

import { existsSync, lstatSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import YAML from 'yaml';
import { runProcess } from '../config/process.js';
import {
  ExtensionError,
  MAX_STDERR_BYTES,
  resolveExtensionPath,
  type ScriptOverrideSettings,
} from './settings.js';
import {
  assertJsonCompatible,
  jsonToYamlMapping,
} from './strict.js';

const MAX_STDERR_SUMMARY = 800;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Never echo the input config; it may contain subscription secrets. */
function summarizeStderr(stderr: Buffer): string {
  const text = stderr.toString('utf8').trim();
  if (text === '') return '(no stderr output)';
  const chars = Array.from(text);
  let summary = chars.slice(0, MAX_STDERR_SUMMARY).join('');
  if (chars.length > MAX_STDERR_SUMMARY) summary += ' ... [truncated]';
  return summary;
}

/** Validate and decode the script's stdout. */
export function parseScriptOutput(stdout: Buffer): Record<string, unknown> {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(stdout);
  } catch {
    throw new ExtensionError('script stdout is not valid UTF-8');
  }
  const trimmed = text.trim();
  if (trimmed === '') {
    throw new ExtensionError(
      'script stdout is empty; expected exactly one JSON object (write diagnostics to stderr)',
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    throw new ExtensionError(
      'script stdout is not a single valid JSON object (diagnostics/logs must go to stderr, ' +
        'not stdout)',
    );
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ExtensionError('script output must be a JSON object');
  }
  const output = value as Record<string, unknown>;
  if (output['schemaVersion'] !== 1) {
    throw new ExtensionError(
      "script output 'schemaVersion' must be the number 1",
    );
  }
  if (!Object.prototype.hasOwnProperty.call(output, 'config')) {
    throw new ExtensionError("script output is missing the 'config' field");
  }
  return jsonToYamlMapping(output['config']);
}

/**
 * Absolute paths a hook may need to inspect its own environment.
 *
 * A hook cannot discover these itself: the candidate it receives is a bare
 * mapping, and a v2 provider path such as `./resources/proxy-provider/0.yaml`
 * is relative to a generation directory that does not exist yet while the hook
 * runs. Scripts therefore used to re-derive the layout by hand and silently
 * degraded when it changed.
 *
 * `activeGenerationDir` is the directory of the currently applied generation,
 * which is what a hook can read to count the nodes a filter will match. It is
 * `null` before the first apply.
 */
export interface ScriptHookPaths {
  readonly instanceRoot: string;
  readonly configRoot: string;
  readonly runtimeDir: string;
  readonly activeConfig: string | null;
  readonly activeGenerationDir: string | null;
  /**
   * Provider name → absolute cache file of the *applied* generation, or null.
   *
   * A hook cannot derive this: the candidate's provider `path` is still the
   * source value (for example `./resources/proxy-providers/0.yaml`) and is only
   * rewritten to its numbered local file after the stages run. Reading this map
   * is how a hook counts the nodes a filter would match without guessing.
   */
  readonly providerCache: Readonly<Record<string, string>> | null;
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Map each applied provider to the cache file the core is using right now. */
function providerCacheOf(
  runtimeDir: string,
  activeConfig: string | null,
): Record<string, string> | null {
  if (activeConfig === null) return null;
  try {
    const parsed = YAML.parse(readFileSync(activeConfig, 'utf8')) as unknown;
    if (!isMapping(parsed)) return null;
    const section = parsed['proxy-providers'];
    if (!isMapping(section)) return null;
    const cache: Record<string, string> = {};
    for (const [name, entry] of Object.entries(section)) {
      if (!isMapping(entry)) continue;
      const path = entry['path'];
      if (typeof path !== 'string' || path === '') continue;
      const absolute = resolve(runtimeDir, path);
      if (existsSync(absolute)) cache[name] = absolute;
    }
    return Object.keys(cache).length === 0 ? null : cache;
  } catch {
    return null;
  }
}

/** Resolve the path context for one hook run; never throws. */
export function scriptHookPaths(
  instanceRoot: string,
  configRoot: string,
): ScriptHookPaths {
  const runtimeDir = join(instanceRoot, 'runtime');
  const activeConfig = join(runtimeDir, 'current');
  let activeGenerationDir: string | null = null;
  let linkPresent = false;
  try {
    linkPresent = lstatSync(activeConfig).isSymbolicLink();
  } catch {
    linkPresent = false;
  }
  if (linkPresent) {
    try {
      activeGenerationDir = dirname(resolve(runtimeDir, readlinkSync(activeConfig)));
    } catch {
      activeGenerationDir = null;
    }
  }
  return {
    instanceRoot: resolve(instanceRoot),
    configRoot: resolve(configRoot),
    runtimeDir: resolve(runtimeDir),
    activeConfig: existsSync(activeConfig) ? resolve(activeConfig) : null,
    activeGenerationDir,
    providerCache: providerCacheOf(
      resolve(runtimeDir),
      existsSync(activeConfig) ? resolve(activeConfig) : null,
    ),
  };
}

/** Run the enabled hook; any failure aborts before any write. */
export async function applyScriptOverride(
  candidate: Record<string, unknown>,
  settings: ScriptOverrideSettings,
  configRoot: string,
  profileName: string,
  paths?: ScriptHookPaths,
): Promise<Record<string, unknown>> {
  const script = resolveExtensionPath(settings.script, configRoot);
  let isFile = false;
  try {
    isFile = statSync(script).isFile();
  } catch {
    isFile = false;
  }
  if (!isFile) {
    throw new ExtensionError(
      `script_override is enabled but the script file was not found: ${script}. ` +
        'Create it or set enabled = false.',
    );
  }

  assertJsonCompatible(candidate);
  const inputBytes = Buffer.from(
    JSON.stringify({
      schemaVersion: 1,
      profile: { name: profileName },
      ...(paths === undefined ? {} : { paths }),
      config: candidate,
    }),
    'utf8',
  );
  if (inputBytes.length > settings.maxOutputBytes) {
    throw new ExtensionError(
      `script input (${inputBytes.length} bytes) exceeds max_output_bytes (${settings.maxOutputBytes})`,
    );
  }

  let result;
  try {
    result = await runProcess({
      program: settings.runtime,
      args: [script],
      stdin: inputBytes,
      timeoutMs: settings.timeoutMs,
      maxStdoutBytes: settings.maxOutputBytes,
      maxStderrBytes: MAX_STDERR_BYTES,
    });
  } catch (error) {
    throw new ExtensionError(
      `Failed to start the Node.js override runtime ${JSON.stringify(settings.runtime)}. ` +
        'Install Node.js or set an absolute executable path in extensions.toml.',
      { cause: error },
    );
  }

  if (result.timedOut) {
    throw new ExtensionError(
      `script override timed out after ${settings.timeoutMs} ms and was terminated`,
    );
  }
  if (result.exitCode !== 0) {
    const status =
      result.exitCode === null
        ? `signal ${result.signal ?? 'unknown'}`
        : `exit code ${result.exitCode}`;
    throw new ExtensionError(
      `script override exited with ${status}:\n${summarizeStderr(result.stderr)}`,
    );
  }
  if (result.stdoutExceeded) {
    throw new ExtensionError(
      `script override stdout exceeded max_output_bytes (${settings.maxOutputBytes})`,
    );
  }
  if (result.stderrExceeded) {
    throw new ExtensionError(
      `script override stderr exceeded the diagnostic limit (${MAX_STDERR_BYTES} bytes)`,
    );
  }

  try {
    return parseScriptOutput(result.stdout);
  } catch (error) {
    throw new ExtensionError(messageOf(error), { cause: error });
  }
}
