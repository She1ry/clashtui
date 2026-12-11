/**
 * Sidecar extension settings (`extensions/extensions.toml`).
 *
 * All extensions default to OFF, so an absent file needs no Node.js and the
 * candidate is upstream-equivalent. Unknown keys are rejected so typos such as
 * `enable = true` fail loudly.
 */

import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { parse as parseToml } from 'smol-toml';

export const DEFAULT_TIMEOUT_MS = 5_000;
export const DEFAULT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
export const MAX_TIMEOUT_MS = 120_000;
export const MAX_OUTPUT_BYTES_LIMIT = 64 * 1024 * 1024;
export const MAX_STDERR_BYTES = 64 * 1024;

/** `[script_override]`. */
export interface ScriptOverrideSettings {
  readonly enabled: boolean;
  readonly runtime: string;
  readonly script: string;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
}

/** `[mixin]`. */
export interface MixinSettings {
  readonly enabled: boolean;
  readonly file: string;
}

/** `[snapshot]`. */
export interface SnapshotSettings {
  readonly enabled: boolean;
  readonly includeProfile: boolean;
}

/** Parsed `extensions.toml`. */
export interface ExtensionsSettings {
  readonly scriptOverride: ScriptOverrideSettings;
  readonly mixin: MixinSettings;
  readonly snapshot: SnapshotSettings;
}

/** Settings/extension failure. */
export class ExtensionError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ExtensionError';
  }
}

export function defaultExtensionsSettings(): ExtensionsSettings {
  return {
    scriptOverride: {
      enabled: false,
      runtime: 'node',
      script: '~/.config/clashtui/extensions/override.mjs',
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxOutputBytes: DEFAULT_MAX_OUTPUT_BYTES,
    },
    mixin: {
      enabled: false,
      file: 'extensions/mixin.yaml',
    },
    snapshot: {
      enabled: true,
      includeProfile: true,
    },
  };
}

/** Path of the sidecar settings file. */
export function extensionsTomlPath(configRoot: string): string {
  return join(configRoot, 'extensions', 'extensions.toml');
}

function mapping(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ExtensionError(`${where} must be a table`);
  }
  return value as Record<string, unknown>;
}

function rejectUnknown(
  table: Record<string, unknown>,
  allowed: readonly string[],
  where: string,
): void {
  for (const key of Object.keys(table)) {
    if (!allowed.includes(key)) {
      throw new ExtensionError(
        `unknown field '${key}' in ${where} (supported: ${allowed.join(', ')})`,
      );
    }
  }
}

function bool(value: unknown, where: string): boolean {
  if (typeof value !== 'boolean') {
    throw new ExtensionError(`${where} must be a boolean`);
  }
  return value;
}

function string(value: unknown, where: string): string {
  if (typeof value !== 'string') {
    throw new ExtensionError(`${where} must be a string`);
  }
  return value;
}

function integer(value: unknown, where: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new ExtensionError(`${where} must be an integer`);
  }
  return value;
}

function parseSettings(document: Record<string, unknown>): ExtensionsSettings {
  rejectUnknown(document, ['script_override', 'mixin', 'snapshot'], 'extensions.toml');
  const defaults = defaultExtensionsSettings();

  let script = defaults.scriptOverride;
  if (document['script_override'] !== undefined) {
    const table = mapping(document['script_override'], '[script_override]');
    rejectUnknown(
      table,
      ['enabled', 'runtime', 'script', 'timeout_ms', 'max_output_bytes'],
      '[script_override]',
    );
    script = {
      enabled:
        table['enabled'] === undefined
          ? script.enabled
          : bool(table['enabled'], '[script_override] enabled'),
      runtime:
        table['runtime'] === undefined
          ? script.runtime
          : string(table['runtime'], '[script_override] runtime'),
      script:
        table['script'] === undefined
          ? script.script
          : string(table['script'], '[script_override] script'),
      timeoutMs:
        table['timeout_ms'] === undefined
          ? script.timeoutMs
          : integer(table['timeout_ms'], '[script_override] timeout_ms'),
      maxOutputBytes:
        table['max_output_bytes'] === undefined
          ? script.maxOutputBytes
          : integer(
              table['max_output_bytes'],
              '[script_override] max_output_bytes',
            ),
    };
  }

  let mixin = defaults.mixin;
  if (document['mixin'] !== undefined) {
    const table = mapping(document['mixin'], '[mixin]');
    rejectUnknown(table, ['enabled', 'file'], '[mixin]');
    mixin = {
      enabled:
        table['enabled'] === undefined
          ? mixin.enabled
          : bool(table['enabled'], '[mixin] enabled'),
      file:
        table['file'] === undefined
          ? mixin.file
          : string(table['file'], '[mixin] file'),
    };
  }

  let snapshot = defaults.snapshot;
  if (document['snapshot'] !== undefined) {
    const table = mapping(document['snapshot'], '[snapshot]');
    rejectUnknown(table, ['enabled', 'include_profile'], '[snapshot]');
    snapshot = {
      enabled:
        table['enabled'] === undefined
          ? snapshot.enabled
          : bool(table['enabled'], '[snapshot] enabled'),
      includeProfile:
        table['include_profile'] === undefined
          ? snapshot.includeProfile
          : bool(table['include_profile'], '[snapshot] include_profile'),
    };
  }

  return { scriptOverride: script, mixin, snapshot };
}

/** Validate settings after defaults and parsing. */
export function validateExtensionsSettings(
  settings: ExtensionsSettings,
): void {
  const script = settings.scriptOverride;
  if (script.timeoutMs < 1 || script.timeoutMs > MAX_TIMEOUT_MS) {
    throw new ExtensionError(
      `[script_override] timeout_ms must be between 1 and ${MAX_TIMEOUT_MS}, got ${script.timeoutMs}`,
    );
  }
  if (
    script.maxOutputBytes < 1 ||
    script.maxOutputBytes > MAX_OUTPUT_BYTES_LIMIT
  ) {
    throw new ExtensionError(
      `[script_override] max_output_bytes must be between 1 and ${MAX_OUTPUT_BYTES_LIMIT}, got ${script.maxOutputBytes}`,
    );
  }
  if (script.enabled) {
    if (script.runtime !== 'node' && !isAbsolute(script.runtime)) {
      throw new ExtensionError(
        `[script_override] runtime must be "node" or an absolute path to a Node.js executable, got ${JSON.stringify(script.runtime)}`,
      );
    }
    if (script.script.trim() === '') {
      throw new ExtensionError(
        '[script_override] enabled but script path is empty',
      );
    }
  }
  if (settings.mixin.enabled && settings.mixin.file.trim() === '') {
    throw new ExtensionError('[mixin] enabled but file path is empty');
  }
}

/**
 * Load `extensions.toml`; a missing file means all-disabled defaults.
 */
export function loadExtensionsSettings(path: string): ExtensionsSettings {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return defaultExtensionsSettings();
    throw new ExtensionError(`Failed to read ${path}: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
  let parsed: unknown;
  try {
    parsed = parseToml(text);
  } catch (error) {
    throw new ExtensionError(
      `Failed to parse ${path}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const settings = parseSettings(mapping(parsed, 'extensions.toml'));
  validateExtensionsSettings(settings);
  return settings;
}

/** Resolve `~`/`~/` and relative paths without a shell. */
export function resolveExtensionPath(
  raw: string,
  configRoot: string,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const trimmed = raw.trim();
  if (trimmed === '~' || trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    const home = environment['HOME'] ?? '';
    const rest =
      trimmed === '~'
        ? ''
        : trimmed.startsWith('~/')
          ? trimmed.slice(2)
          : trimmed.slice(2);
    return rest === '' ? home : join(home, rest);
  }
  if (isAbsolute(trimmed)) return trimmed;
  return join(configRoot, trimmed);
}
