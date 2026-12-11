/**
 * Versioned, user-owned configuration stored beside the conventional
 * per-profile scripts. This is desired policy; runtime state stays in the
 * instance's state and generation records.
 */

import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
} from 'node:fs';
import type { Stats } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { parseDocument, stringify } from 'yaml';

import { writeAtomicDetailed, type AtomicIo } from './atomic.js';
import { isProfileId } from './ids.js';
import {
  JsonShapeError,
  expectArray,
  expectBoolean,
  expectInteger,
  expectLiteral,
  expectObject,
  expectString,
} from './json.js';
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from './instance.js';

export const USER_CONFIG_SCHEMA_VERSION = 1;
export const USER_CONFIG_FILE = 'clashtui.yaml';
export const MIN_USER_REFRESH_SECONDS = 300;
export const MAX_USER_REFRESH_SECONDS = 604_800;
export const MAX_USER_CONFIG_BYTES = 1024 * 1024;
export const MAX_USER_PROFILES = 1000;

const PORT_KEYS = ['mixed', 'http', 'socks', 'redir', 'tproxy'] as const;
const PROFILE_SETTING_KEYS = [
  'mixed-port',
  'port',
  'socks-port',
  'redir-port',
  'tproxy-port',
  'allow-lan',
  'mode',
  'log-level',
  'tun',
] as const;

export type UserConfigPortName = (typeof PORT_KEYS)[number];
export type UserProfileSource =
  | { readonly kind: 'url'; readonly url: string }
  | { readonly kind: 'file'; readonly path: string };

export interface UserProfileSchedule {
  readonly enabled: boolean;
  readonly intervalSeconds: number | null;
}

export interface UserProfileSettings {
  readonly 'mixed-port'?: number;
  readonly port?: number;
  readonly 'socks-port'?: number;
  readonly 'redir-port'?: number;
  readonly 'tproxy-port'?: number;
  readonly 'allow-lan'?: boolean;
  readonly mode?: 'rule' | 'global' | 'direct';
  readonly 'log-level'?: 'silent' | 'error' | 'warning' | 'info' | 'debug';
  readonly tun?: { readonly enable: boolean };
}

export interface UserConfigProfile {
  readonly profileId: string;
  readonly name: string;
  readonly source: UserProfileSource;
  readonly schedule: UserProfileSchedule;
  readonly settings: UserProfileSettings;
  /** Explicit proxy-group selections are personal state, not core config. */
  readonly selections: Readonly<Record<string, string>>;
}

export interface UserConfig {
  readonly schemaVersion: 1;
  readonly activeProfileId: string | null;
  readonly network: {
    readonly ports: Readonly<Record<UserConfigPortName, number | null>>;
    readonly tun: { readonly enabled: boolean };
  };
  readonly profiles: readonly UserConfigProfile[];
  readonly ui: { readonly language: 'zh' | 'en' };
}

export interface ReadUserConfigResult {
  readonly config: UserConfig;
  readonly digest: string;
}

export interface UserConfigWriteResult {
  readonly digest: string;
  readonly durabilityWarning: string | null;
}

export interface UserConfigFileOptions {
  readonly uid?: number;
  readonly io?: AtomicIo;
}

export class UserConfigError extends Error {
  readonly code: 'invalid_config' | 'private_path' | 'io';

  constructor(
    code: UserConfigError['code'],
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
    this.name = 'UserConfigError';
    this.code = code;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

function fail(where: string, message: string): never {
  throw new UserConfigError('invalid_config', `${where}: ${message}`);
}

function parseProfileId(value: unknown, where: string): string {
  if (typeof value !== 'string' || !isProfileId(value)) {
    throw new JsonShapeError(`${where}: expected a stable profile ID (prof_<24 hex>)`);
  }
  return value;
}

function parseProfileName(value: unknown, where: string): string {
  const name = expectString(value, where, { minLength: 1, maxLength: 128 });
  if (name.trim() === '') fail(where, 'name must not be blank');
  if (/[\\/\u0000-\u001f\u007f-\u009f]/.test(name)) {
    fail(where, 'name must not contain path separators or control characters');
  }
  return name;
}

function parseSource(value: unknown, where: string): UserProfileSource {
  const source = expectObject(value, where);
  const kind = expectLiteral(source['kind'], `${where}.kind`, ['url', 'file']);
  if (kind === 'url') {
    const record = expectObject(source, where, ['kind', 'url']);
    const urlText = expectString(record['url'], `${where}.url`, {
      minLength: 1,
      maxLength: 8192,
    });
    let parsed: URL;
    try {
      parsed = new URL(urlText);
    } catch {
      fail(`${where}.url`, 'must be an absolute HTTP or HTTPS URL');
    }
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.hostname.length === 0
    ) {
      fail(`${where}.url`, 'must be an absolute HTTP or HTTPS URL');
    }
    return { kind, url: urlText };
  }

  const record = expectObject(source, where, ['kind', 'path']);
  const filePath = expectString(record['path'], `${where}.path`, {
    minLength: 1,
    maxLength: 4096,
  });
  if (/[\u0000-\u001f\u007f-\u009f]/.test(filePath)) {
    fail(`${where}.path`, 'must not contain control characters');
  }
  return { kind, path: filePath };
}

function parseSchedule(value: unknown, where: string): UserProfileSchedule {
  const record = expectObject(value, where, ['enabled', 'intervalSeconds']);
  const enabled = expectBoolean(record['enabled'], `${where}.enabled`);
  const rawInterval = record['intervalSeconds'];
  const intervalSeconds = rawInterval === null
    ? null
    : expectInteger(rawInterval, `${where}.intervalSeconds`, {
        min: MIN_USER_REFRESH_SECONDS,
        max: MAX_USER_REFRESH_SECONDS,
      });
  if (enabled && intervalSeconds === null) {
    fail(where, 'an enabled schedule requires intervalSeconds');
  }
  return { enabled, intervalSeconds };
}

function parsePort(value: unknown, where: string): number | null {
  if (value === null) return null;
  return expectInteger(value, where, { min: 0, max: 65535 });
}

function parseNetwork(value: unknown, where: string): UserConfig['network'] {
  const network = expectObject(value, where, ['ports', 'tun']);
  const portsRecord = expectObject(network['ports'], `${where}.ports`, PORT_KEYS);
  const ports = Object.fromEntries(
    PORT_KEYS.map((key) => [key, parsePort(portsRecord[key], `${where}.ports.${key}`)]),
  ) as Record<UserConfigPortName, number | null>;
  const tunRecord = expectObject(network['tun'], `${where}.tun`, ['enabled']);
  return {
    ports,
    tun: { enabled: expectBoolean(tunRecord['enabled'], `${where}.tun.enabled`) },
  };
}

function parseProfileSettings(value: unknown, where: string): UserProfileSettings {
  const settings = expectObject(value, where, PROFILE_SETTING_KEYS);
  const result: {
    'mixed-port'?: number;
    port?: number;
    'socks-port'?: number;
    'redir-port'?: number;
    'tproxy-port'?: number;
    'allow-lan'?: boolean;
    mode?: 'rule' | 'global' | 'direct';
    'log-level'?: 'silent' | 'error' | 'warning' | 'info' | 'debug';
    tun?: { enable: boolean };
  } = {};
  for (const key of [
    'mixed-port',
    'port',
    'socks-port',
    'redir-port',
    'tproxy-port',
  ] as const) {
    const raw = settings[key];
    if (raw !== undefined) result[key] = expectInteger(raw, `${where}.${key}`, { min: 0, max: 65535 });
  }
  if (settings['allow-lan'] !== undefined) {
    result['allow-lan'] = expectBoolean(settings['allow-lan'], `${where}.allow-lan`);
  }
  if (settings['mode'] !== undefined) {
    result['mode'] = expectLiteral(settings['mode'], `${where}.mode`, [
      'rule',
      'global',
      'direct',
    ]);
  }
  if (settings['log-level'] !== undefined) {
    result['log-level'] = expectLiteral(settings['log-level'], `${where}.log-level`, [
      'silent',
      'error',
      'warning',
      'info',
      'debug',
    ]);
  }
  if (settings['tun'] !== undefined) {
    const tun = expectObject(settings['tun'], `${where}.tun`, ['enable']);
    result['tun'] = { enable: expectBoolean(tun['enable'], `${where}.tun.enable`) };
  }
  return result;
}

function parseSelections(value: unknown, where: string): Readonly<Record<string, string>> {
  const selections = expectObject(value, where);
  const entries = Object.entries(selections);
  if (entries.length > 512) fail(where, 'at most 512 proxy selections are allowed');
  const result: Record<string, string> = {};
  for (const [group, node] of entries) {
    if (group.length === 0 || group.length > 256) {
      fail(where, 'selection keys must be 1..256 characters');
    }
    result[group] = expectString(node, `${where}.${group}`, {
      minLength: 1,
      maxLength: 256,
    });
  }
  return result;
}

function parseProfile(value: unknown, index: number): UserConfigProfile {
  const where = `profiles[${String(index)}]`;
  const profile = expectObject(value, where, [
    'profileId',
    'name',
    'source',
    'schedule',
    'settings',
    'selections',
  ]);
  const source = parseSource(profile['source'], `${where}.source`);
  const schedule = parseSchedule(profile['schedule'], `${where}.schedule`);
  if (source.kind === 'file' && schedule.enabled) {
    fail(`${where}.schedule`, 'local file profiles cannot have an enabled refresh schedule');
  }
  if (!schedule.enabled && schedule.intervalSeconds !== null) {
    fail(`${where}.schedule.intervalSeconds`, 'must be null when the schedule is disabled');
  }
  return {
    profileId: parseProfileId(profile['profileId'], `${where}.profileId`),
    name: parseProfileName(profile['name'], `${where}.name`),
    source,
    schedule,
    settings: parseProfileSettings(profile['settings'], `${where}.settings`),
    selections: parseSelections(profile['selections'], `${where}.selections`),
  };
}

/** Validate an already-decoded document, rejecting every unknown schema key. */
export function parseUserConfig(value: unknown, where = USER_CONFIG_FILE): UserConfig {
  try {
    const record = expectObject(value, where, [
      'schemaVersion',
      'activeProfileId',
      'network',
      'profiles',
      'ui',
    ]);
    const version = expectInteger(record['schemaVersion'], `${where}.schemaVersion`);
    if (version !== USER_CONFIG_SCHEMA_VERSION) {
      fail(
        `${where}.schemaVersion`,
        `unsupported version ${String(version)} (this build supports ${String(USER_CONFIG_SCHEMA_VERSION)})`,
      );
    }
    const rawProfiles = expectArray(record['profiles'], `${where}.profiles`);
    if (rawProfiles.length > MAX_USER_PROFILES) {
      fail(`${where}.profiles`, `at most ${String(MAX_USER_PROFILES)} profiles are allowed`);
    }
    const profiles = rawProfiles.map(parseProfile);
    const ids = new Set<string>();
    for (const profile of profiles) {
      if (ids.has(profile.profileId)) {
        fail(`${where}.profiles`, `duplicate profile ID ${profile.profileId}`);
      }
      ids.add(profile.profileId);
    }
    const activeProfileId = record['activeProfileId'] === null
      ? null
      : parseProfileId(record['activeProfileId'], `${where}.activeProfileId`);
    if (activeProfileId !== null && !ids.has(activeProfileId)) {
      fail(`${where}.activeProfileId`, 'must reference a profile in profiles');
    }
    const ui = expectObject(record['ui'], `${where}.ui`, ['language']);
    return {
      schemaVersion: USER_CONFIG_SCHEMA_VERSION,
      activeProfileId,
      network: parseNetwork(record['network'], `${where}.network`),
      profiles,
      ui: {
        language: expectLiteral(ui['language'], `${where}.ui.language`, ['zh', 'en']),
      },
    };
  } catch (error) {
    if (error instanceof UserConfigError) throw error;
    const message = messageOf(error);
    throw new UserConfigError('invalid_config', redactConfigDiagnostic(message), {
      cause: error,
    });
  }
}

/** Parse YAML while keeping parser diagnostics free of source text and secrets. */
export function parseUserConfigText(text: string, where = USER_CONFIG_FILE): UserConfig {
  if (Buffer.byteLength(text, 'utf8') > MAX_USER_CONFIG_BYTES) {
    throw new UserConfigError(
      'invalid_config',
      `${where}: file exceeds the ${String(MAX_USER_CONFIG_BYTES)} byte limit`,
    );
  }
  const document = parseDocument(text, { uniqueKeys: true, prettyErrors: false });
  if (document.errors.length > 0) {
    const first = document.errors[0];
    const line = first?.linePos?.[0]?.line;
    const location = line === undefined ? where : `${where}:${String(line)}`;
    const code = first?.code ?? 'YAML_PARSE_ERROR';
    throw new UserConfigError(
      'invalid_config',
      `${location}: invalid YAML (${code}); the document was not applied`,
    );
  }
  let value: unknown;
  try {
    value = document.toJS({ mapAsMap: false, maxAliasCount: 20 });
  } catch {
    throw new UserConfigError(
      'invalid_config',
      `${where}: YAML aliases or values exceed parser limits`,
    );
  }
  return parseUserConfig(value, where);
}

/** Serialize the validated model as YAML without changing policy. */
export function serializeUserConfig(config: UserConfig): string {
  return stringify(parseUserConfig(config), { lineWidth: 0 });
}

/** Copy suitable for IPC, status and operation output; source locations stay private. */
export function redactUserConfig(config: UserConfig): Readonly<Record<string, unknown>> {
  return {
    ...config,
    profiles: config.profiles.map((profile) => ({
      ...profile,
      source:
        profile.source.kind === 'url'
          ? { kind: 'url', url: '<redacted>' }
          : { kind: 'file', path: '<redacted>' },
    })),
  };
}

/** Remove credential-shaped substrings from parser/validation diagnostics. */
export function redactConfigDiagnostic(message: string): string {
  return message
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/(https?:\/\/)[^\s"'<>]+/gi, '<url>')
    .replace(/(token|secret|password|passwd|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .slice(0, 4096);
}

function ownerUid(options: { readonly uid?: number } = {}): number | undefined {
  return options.uid ?? (process.getuid === undefined ? undefined : process.getuid());
}

/** Require an existing user configuration directory to be owned and `0700`. */
export function assertPrivateUserConfigDir(
  path: string,
  options: { readonly uid?: number } = {},
): Stats {
  let info: Stats;
  try {
    info = lstatSync(path);
  } catch (error) {
    throw new UserConfigError('private_path', `private directory ${path} is not accessible: ${messageOf(error)}`, { cause: error });
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new UserConfigError('private_path', `private directory ${path} must be a real directory`);
  }
  const mode = info.mode & 0o777;
  if ((mode & 0o077) !== 0) {
    throw new UserConfigError(
      'private_path',
      `private directory ${path} has mode ${mode.toString(8)}; expected 0700`,
    );
  }
  const uid = ownerUid(options);
  if (uid !== undefined && info.uid !== uid) {
    throw new UserConfigError('private_path', `private directory ${path} is owned by uid ${String(info.uid)}, expected uid ${String(uid)}`);
  }
  return info;
}

/** Require a regular user-owned file with no group/other access. */
export function assertPrivateUserConfigFile(
  path: string,
  options: { readonly uid?: number } = {},
): Stats {
  let info: Stats;
  try {
    info = lstatSync(path);
  } catch (error) {
    throw new UserConfigError('private_path', `private file ${path} is not accessible: ${messageOf(error)}`, { cause: error });
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new UserConfigError('private_path', `private file ${path} must be a regular file, not a symlink`);
  }
  const mode = info.mode & 0o777;
  if ((mode & 0o077) !== 0) {
    throw new UserConfigError(
      'private_path',
      `private file ${path} has mode ${mode.toString(8)}; expected 0600`,
    );
  }
  const uid = ownerUid(options);
  if (uid !== undefined && info.uid !== uid) {
    throw new UserConfigError('private_path', `private file ${path} is owned by uid ${String(info.uid)}, expected uid ${String(uid)}`);
  }
  return info;
}

/** Create a `0700` config directory if absent; existing permissions are checked, never widened. */
export function ensurePrivateUserConfigDir(
  path: string,
  options: { readonly uid?: number } = {},
): void {
  try {
    mkdirSync(path, { recursive: true, mode: PRIVATE_DIR_MODE });
  } catch (error) {
    throw new UserConfigError('private_path', `failed to create private directory ${path}: ${messageOf(error)}`, { cause: error });
  }
  assertPrivateUserConfigDir(path, options);
}

export function resolveUserConfigPath(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const xdg = env['XDG_CONFIG_HOME'];
  const root = xdg !== undefined && isAbsolute(xdg) ? xdg : env['HOME'];
  if (root === undefined || !isAbsolute(root)) {
    throw new UserConfigError(
      'private_path',
      'cannot resolve the user config directory: set an absolute XDG_CONFIG_HOME or HOME',
    );
  }
  return join(root, ...(root === xdg ? ['clashtui', USER_CONFIG_FILE] : ['.config', 'clashtui', USER_CONFIG_FILE]));
}

export const DEFAULT_USER_CONFIG: UserConfig = parseUserConfig({
  schemaVersion: USER_CONFIG_SCHEMA_VERSION,
  activeProfileId: null,
  network: {
    ports: { mixed: 7890, http: null, socks: null, redir: null, tproxy: null },
    tun: { enabled: false },
  },
  profiles: [],
  ui: { language: 'zh' },
});

export const DEFAULT_USER_CONFIG_YAML = [
  '# ClashTui user configuration. Keep this file and sibling profile scripts private.',
  '# Only the documented schemaVersion 1 fields are accepted.',
  'schemaVersion: 1',
  'activeProfileId: null',
  'network:',
  '  ports:',
  '    mixed: 7890',
  '    http: null',
  '    socks: null',
  '    redir: null',
  '    tproxy: null',
  '  tun:',
  '    enabled: false',
  'profiles: []',
  'ui:',
  '  language: zh',
  '',
].join('\n');

function digestText(text: string): string {
  return sha256(text);
}

/** Read only a private, user-owned YAML file. */
export function readUserConfigFile(
  path: string,
  options: { readonly uid?: number } = {},
): ReadUserConfigResult {
  assertPrivateUserConfigDir(dirname(path), options);
  assertPrivateUserConfigFile(path, options);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new UserConfigError('io', `failed to read user config ${path}: ${messageOf(error)}`, { cause: error });
  }
  return { config: parseUserConfigText(text, path), digest: digestText(text) };
}

/** Create the annotated default only when the file is absent, then load it. */
export function ensureUserConfigFile(
  path = resolveUserConfigPath(),
  options: UserConfigFileOptions = {},
): ReadUserConfigResult {
  const directory = dirname(path);
  try {
    mkdirSync(directory, { recursive: true, mode: PRIVATE_DIR_MODE });
  } catch (error) {
    throw new UserConfigError('private_path', `failed to create private directory ${directory}: ${messageOf(error)}`, { cause: error });
  }
  assertPrivateUserConfigDir(directory, options);
  try {
    lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new UserConfigError('io', `failed to inspect user config ${path}: ${messageOf(error)}`, { cause: error });
    }
    try {
      writeAtomicDetailed(path, DEFAULT_USER_CONFIG_YAML, {
        mode: PRIVATE_FILE_MODE,
        noReplace: true,
        rejectSymlink: true,
        ...(options.io === undefined ? {} : { io: options.io }),
      });
    } catch (writeError) {
      // An atomic create can lose a race to another first-start process. Read
      // the winner; all other failures keep their concrete path and cause.
      try {
        return readUserConfigFile(path, options);
      } catch {
        throw new UserConfigError('io', `failed to create user config ${path}: ${messageOf(writeError)}`, { cause: writeError });
      }
    }
  }
  return readUserConfigFile(path, options);
}

/** Atomically save validated policy with owner-only permissions. */
export function writeUserConfigFile(
  path: string,
  config: UserConfig,
  options: UserConfigFileOptions = {},
): UserConfigWriteResult {
  assertPrivateUserConfigDir(dirname(path), options);
  let exists = false;
  try {
    lstatSync(path);
    exists = true;
    assertPrivateUserConfigFile(path, options);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const text = serializeUserConfig(config);
  const result = writeAtomicDetailed(path, text, {
    mode: PRIVATE_FILE_MODE,
    noReplace: !exists,
    rejectSymlink: true,
    ...(options.io === undefined ? {} : { io: options.io }),
  });
  return { digest: digestText(text), durabilityWarning: result.durabilityWarning };
}
