/**
 * Instance record (v2) and private directory resolution.
 *
 * `instance.json` is the only file that names the instance: its stable ID, the
 * owning OS user, the fixed service identifiers and the managed endpoints.
 * Credentials (controller secret, tokens) are never stored here; they live in
 * private files with mode `0600` under the runtime directory.
 *
 * Readers validate strictly and **never** create, repair or normalize a file:
 * a read of a missing instance returns `undefined` and leaves the filesystem
 * untouched. Creation belongs to the explicit setup flow.
 */

import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

import { assertId } from './ids.js';
import {
  JsonShapeError,
  expectInteger,
  expectLiteral,
  expectObject,
  expectString,
  expectTimestamp,
  parseJsonObject,
} from './json.js';

/** Version written by new setup plans. Older v2 records remain readable. */
export const INSTANCE_SCHEMA_VERSION = 3;

/** Private directories are `0700`; private files are `0600`. */
export const PRIVATE_DIR_MODE = 0o700;
export const PRIVATE_FILE_MODE = 0o600;

/** Linux `sun_path` is 108 bytes including the terminating NUL. */
export const MAX_CONTROL_SOCKET_PATH_BYTES = 107;

/** Service manager backend for native units. */
export type CoreBackend = 'systemd' | 'openrc';

/** Lifecycle used by this instance; external means the environment starts it. */
export type InstanceBackend = CoreBackend | 'external';

export type InstanceSchemaVersion = 2 | 3;

/** Fixed service identifiers; the core service is independent of the manager. */
export interface InstanceServices {
  readonly manager: string;
  readonly core: string;
}

/** Managed endpoints forced onto every generation. */
export interface InstanceEndpoints {
  /** Loopback `host:port` for the Mihomo external controller. */
  readonly controller: string;
  /** Mixed proxy port; `0` disables the inbound. */
  readonly mixedPort: number;
}

/** `instance.json`. */
export interface InstanceRecord {
  readonly schemaVersion: InstanceSchemaVersion;
  readonly instanceId: string;
  /** Owning OS user; manager and core run as this user. */
  readonly user: string;
  readonly backend: InstanceBackend;
  readonly services: InstanceServices;
  readonly endpoints: InstanceEndpoints;
  readonly createdAt: string;
}

/** Instance record/path failure. */
export class InstanceError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'InstanceError';
  }
}

/** Path boundary failure. */
export class V2PathError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'V2PathError';
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const USER_PATTERN = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/;
const SERVICE_PATTERN = /^[A-Za-z0-9_.@-]+$/;
const CONTROLLER_PATTERN = /^(127\.0\.0\.1|localhost|\[::1\]):([0-9]{1,5})$/;

export interface ControllerEndpoint {
  readonly host: string;
  readonly port: number;
  readonly text: string;
}

/**
 * Validate a managed controller endpoint.
 *
 * Only loopback listeners are accepted: a controller bound to `0.0.0.0` would
 * expose the proxy API beyond the instance user.
 */
export function parseControllerEndpoint(
  value: unknown,
  where: string,
): ControllerEndpoint {
  const text = expectString(value, where, { minLength: 1, maxLength: 64 });
  const match = CONTROLLER_PATTERN.exec(text);
  if (match === null) {
    throw new JsonShapeError(
      `${where}: expected a loopback host:port (127.0.0.1, localhost or [::1]), got ${JSON.stringify(text)}`,
    );
  }
  const port = Number(match[2]);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new JsonShapeError(`${where}: controller port must be 1..65535`);
  }
  return { host: match[1] as string, port, text };
}

function parseServices(value: unknown, where: string): InstanceServices {
  const record = expectObject(value, where, ['manager', 'core']);
  const parse = (name: 'manager' | 'core'): string => {
    const text = expectString(record[name], `${where}.${name}`, {
      minLength: 1,
      maxLength: 64,
      pattern: SERVICE_PATTERN,
      patternHint: 'a fixed service name ([A-Za-z0-9_.@-])',
    });
    return text;
  };
  const services = { manager: parse('manager'), core: parse('core') };
  if (services.manager === services.core) {
    throw new JsonShapeError(
      `${where}: the manager and core services must be distinct (a manager stop must not stop the core)`,
    );
  }
  return services;
}

function parseEndpoints(value: unknown, where: string): InstanceEndpoints {
  const record = expectObject(value, where, ['controller', 'mixedPort']);
  return {
    controller: parseControllerEndpoint(record['controller'], `${where}.controller`)
      .text,
    mixedPort: expectInteger(record['mixedPort'], `${where}.mixedPort`, {
      min: 0,
      max: 65535,
    }),
  };
}

/** Validate an already-decoded instance record. */
export function parseInstance(
  value: unknown,
  where = 'instance.json',
): InstanceRecord {
  const record = expectObject(value, where, [
    'schemaVersion',
    'instanceId',
    'user',
    'backend',
    'services',
    'endpoints',
    'createdAt',
  ]);
  const schemaVersion = expectInteger(record['schemaVersion'], `${where}.schemaVersion`);
  if (schemaVersion !== 2 && schemaVersion !== INSTANCE_SCHEMA_VERSION) {
    throw new InstanceError(
      `${where}: unsupported instance schema version ${String(schemaVersion)} ` +
        `(this build understands versions 2 and ${String(INSTANCE_SCHEMA_VERSION)}; ` +
        'run an explicit setup/migration instead of guessing the format)',
    );
  }
  const user = expectString(record['user'], `${where}.user`, {
    minLength: 1,
    maxLength: 64,
    pattern: USER_PATTERN,
    patternHint: 'an OS user name',
  });
  const backend = expectLiteral(
    record['backend'],
    `${where}.backend`,
    schemaVersion === 2 ? ['systemd', 'openrc'] : ['systemd', 'openrc', 'external'],
  );
  return {
    schemaVersion: schemaVersion as InstanceSchemaVersion,
    instanceId: assertId('instance', record['instanceId'], `${where}.instanceId`),
    user,
    backend,
    services: parseServices(record['services'], `${where}.services`),
    endpoints: parseEndpoints(record['endpoints'], `${where}.endpoints`),
    createdAt: expectTimestamp(record['createdAt'], `${where}.createdAt`),
  };
}

/** Parse `instance.json` text. */
export function parseInstanceText(
  text: string,
  where = 'instance.json',
): InstanceRecord {
  return parseInstance(parseJsonObject(text, where), where);
}

/**
 * Read `instance.json`.
 *
 * Returns `undefined` when the file does not exist; never creates it.
 */
export function readInstance(path: string): InstanceRecord | undefined {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new InstanceError(
      `Failed to read instance file ${path}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  try {
    return parseInstanceText(text, path);
  } catch (error) {
    throw new InstanceError(
      `Failed to parse instance file ${path}: ${messageOf(error)}`,
      { cause: error },
    );
  }
}

/** Serialize an instance record as stable, validated JSON. */
export function serializeInstance(instance: InstanceRecord): string {
  const validated = parseInstance(instance, 'instance.json');
  return `${JSON.stringify(validated, null, 2)}\n`;
}

function assertSegment(segment: string, where: string): void {
  if (typeof segment !== 'string' || segment.length === 0) {
    throw new V2PathError(`${where}: path component must be a non-empty string`);
  }
  if (segment.includes('\u0000')) {
    throw new V2PathError(`${where}: path component must not contain NUL`);
  }
  if (isAbsolute(segment)) {
    throw new V2PathError(`${where}: absolute path component is not allowed`);
  }
  if (segment.includes('/') || segment.includes('\\')) {
    throw new V2PathError(
      `${where}: path component must not contain a separator: ${JSON.stringify(segment)}`,
    );
  }
  if (segment === '.' || segment === '..') {
    throw new V2PathError(`${where}: path component must not be ${segment}`);
  }
}

/**
 * Resolve `segments` below `root`, refusing any escape.
 *
 * Each segment is a single path component; the resolved path must still be
 * inside `root`. This is a lexical check (no filesystem access), so it works
 * for not-yet-created files and cannot be defeated by a missing parent.
 */
export function resolveWithin(root: string, ...segments: readonly string[]): string {
  if (!isAbsolute(root)) {
    throw new V2PathError(`resolveWithin: root must be absolute: ${root}`);
  }
  const canonicalRoot = resolve(root);
  segments.forEach((segment, index) => {
    assertSegment(segment, `resolveWithin(${canonicalRoot})[${String(index)}]`);
  });
  const target = resolve(canonicalRoot, ...segments);
  const rel = relative(canonicalRoot, target);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new V2PathError(
      `resolveWithin: ${JSON.stringify(segments.join('/'))} escapes ${canonicalRoot}`,
    );
  }
  return target;
}

/** Fixed v2 layout below one instance root (design §4). */
export interface InstancePaths {
  readonly root: string;
  readonly instanceFile: string;
  readonly stateDir: string;
  readonly currentStateFile: string;
  readonly profilesDir: string;
  readonly generationsDir: string;
  readonly runtimeDir: string;
  readonly runtimeCurrent: string;
  readonly binDir: string;
  readonly binCurrent: string;
  readonly binVersionsDir: string;
  readonly operationsDir: string;
  readonly transactionsDir: string;
  readonly backupsDir: string;
  readonly migrationBackupsDir: string;
  readonly locksDir: string;
  readonly logsDir: string;
  readonly runDir: string;
}

export function instancePaths(root: string): InstancePaths {
  return {
    root: resolve(root),
    instanceFile: resolveWithin(root, 'instance.json'),
    stateDir: resolveWithin(root, 'state'),
    currentStateFile: resolveWithin(root, 'state', 'current.json'),
    profilesDir: resolveWithin(root, 'profiles'),
    generationsDir: resolveWithin(root, 'generations'),
    runtimeDir: resolveWithin(root, 'runtime'),
    runtimeCurrent: resolveWithin(root, 'runtime', 'current'),
    binDir: resolveWithin(root, 'bin'),
    binCurrent: resolveWithin(root, 'bin', 'current'),
    binVersionsDir: resolveWithin(root, 'bin', 'versions'),
    operationsDir: resolveWithin(root, 'operations'),
    transactionsDir: resolveWithin(root, 'transactions'),
    backupsDir: resolveWithin(root, 'backups'),
    migrationBackupsDir: resolveWithin(root, 'backups', 'migration'),
    locksDir: resolveWithin(root, 'locks'),
    logsDir: resolveWithin(root, 'logs'),
    runDir: resolveWithin(root, 'run'),
  };
}

export function profileDir(root: string, profileId: string): string {
  assertId('profile', profileId, 'profileId');
  return resolveWithin(root, 'profiles', profileId);
}

export function profileSourcesDir(root: string, profileId: string): string {
  return resolveWithin(profileDir(root, profileId), 'sources');
}

export function profileSourceRevisionDir(
  root: string,
  profileId: string,
  revision: number,
): string {
  assertRevisionComponent(revision);
  return resolveWithin(
    profileSourcesDir(root, profileId),
    String(revision),
  );
}

export function profileAssetsDir(root: string, profileId: string): string {
  return resolveWithin(profileDir(root, profileId), 'assets');
}

export function generationDir(root: string, generationId: string): string {
  assertId('generation', generationId, 'generationId');
  return resolveWithin(root, 'generations', generationId);
}

export function generationManifestPath(
  root: string,
  generationId: string,
): string {
  return resolveWithin(generationDir(root, generationId), 'manifest.json');
}

export function generationConfigPath(root: string, generationId: string): string {
  return resolveWithin(generationDir(root, generationId), 'config.yaml');
}

function assertRevisionComponent(revision: number): void {
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new V2PathError(
      `source revision must be a non-negative safe integer, got ${String(revision)}`,
    );
  }
}

/** Where the control socket and token live. */
export interface ResolvedRuntimeDir {
  readonly dir: string;
  readonly source: 'xdg' | 'instance';
}

export interface RuntimeDirInput {
  readonly root: string;
  readonly instanceId: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/**
 * Resolve the runtime directory.
 *
 * `$XDG_RUNTIME_DIR/clashtui/<instance-id>` when the variable is set to an
 * absolute path; otherwise the instance-private `run/`. A relative or empty
 * `XDG_RUNTIME_DIR` is invalid per the XDG spec and is treated as unavailable.
 */
export function resolveRuntimeDir(input: RuntimeDirInput): ResolvedRuntimeDir {
  assertId('instance', input.instanceId, 'instanceId');
  const xdg = input.env['XDG_RUNTIME_DIR'];
  if (xdg !== undefined && xdg.length > 0 && isAbsolute(xdg)) {
    return {
      dir: resolveWithin(xdg, 'clashtui', input.instanceId),
      source: 'xdg',
    };
  }
  return { dir: instancePaths(input.root).runDir, source: 'instance' };
}

/**
 * Absolute control socket path.
 *
 * Exceeding the Linux `sun_path` limit is an explicit error: the design
 * forbids relaxing permissions or falling back to TCP.
 */
export function controlSocketPath(runtimeDir: string): string {
  const socket = resolveWithin(runtimeDir, 'control.sock');
  const bytes = Buffer.byteLength(socket, 'utf8');
  if (bytes > MAX_CONTROL_SOCKET_PATH_BYTES) {
    throw new V2PathError(
      `control socket path is ${String(bytes)} bytes, exceeds the ${String(MAX_CONTROL_SOCKET_PATH_BYTES)}-byte limit: ${socket}. ` +
        'Set XDG_RUNTIME_DIR to a shorter directory; clashtui will not widen permissions or fall back to TCP.',
    );
  }
  return socket;
}

export function controlTokenPath(runtimeDir: string): string {
  return resolveWithin(runtimeDir, 'control.token');
}

export interface PrivateDirOptions {
  /** Expected owner; defaults to the current process uid when available. */
  readonly uid?: number;
}

/**
 * Require an existing directory to be private (`0700`), owned by the instance
 * user and not a symlink.
 */
export function assertPrivateDir(
  path: string,
  options: PrivateDirOptions = {},
): Stats {
  let info: Stats;
  try {
    info = lstatSync(path);
  } catch (error) {
    throw new V2PathError(
      `private directory ${path} is not accessible: ${messageOf(error)}`,
      { cause: error },
    );
  }
  if (info.isSymbolicLink()) {
    throw new V2PathError(`private directory ${path} must not be a symlink`);
  }
  if (!info.isDirectory()) {
    throw new V2PathError(`private path ${path} is not a directory`);
  }
  const mode = info.mode & 0o777;
  if ((mode & 0o077) !== 0) {
    throw new V2PathError(
      `private directory ${path} has mode ${mode.toString(8)}; expected 0700 (group/other bits must be clear)`,
    );
  }
  const uid = options.uid ?? (process.getuid === undefined ? undefined : process.getuid());
  if (uid !== undefined && info.uid !== uid) {
    throw new V2PathError(
      `private directory ${path} is owned by uid ${String(info.uid)}, expected uid ${String(uid)}`,
    );
  }
  return info;
}

/**
 * Create `path` (and missing parents) as a private directory and verify it.
 *
 * Existing directories are verified, never silently widened or chmodded.
 */
export function ensurePrivateDir(
  path: string,
  options: PrivateDirOptions = {},
): void {
  try {
    mkdirSync(path, { recursive: true, mode: PRIVATE_DIR_MODE });
  } catch (error) {
    throw new V2PathError(
      `failed to create private directory ${path}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  assertPrivateDir(path, options);
}
