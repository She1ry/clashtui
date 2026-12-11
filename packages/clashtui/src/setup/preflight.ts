/**
 * Read-only host preflight for guided setup.
 *
 * Detection must never mutate anything (spec: guided-installation "Unsupported
 * hosts fail before mutation"): this module only reads `/etc/os-release`,
 * process facts and unit metadata, and it resolves a service's owner through
 * `systemctl show`, which is unprivileged by design. A host it cannot classify
 * is reported as unsupported rather than guessed at, and the caller is expected
 * to stop before any download, instance creation or registration when a
 * required platform, architecture or runtime check fails. Distro metadata is
 * displayed for context, never used as an allowlist.
 */

import { spawnSync } from 'node:child_process';
import { accessSync, constants as fsConstants, existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';

import { instancePaths, readInstance } from '../config/instance.js';
import type { InstanceRecord } from '../config/instance.js';

/** Minimum JavaScript runtime for supported Linux hosts. */
export const MIN_NODE_MAJOR = 22;

export type MissingRequirement =
  | 'linux'
  | 'architecture'
  | 'node'
  | 'npm';

export type ServiceManagerCapability = 'systemd' | 'openrc' | 'external';

export interface OsRelease {
  readonly id: string;
  readonly idLike: readonly string[];
  readonly prettyName: string;
  readonly versionId: string;
}

export interface ServiceOwnership {
  readonly unit: string;
  /** `loaded`/`masked`/`not-found`; `not-found` means nobody owns the name. */
  readonly loadState: string;
  readonly activeState: string;
  readonly unitFileState: string;
  readonly mainPid: number;
  /** `ExecStart` exactly as the backend reports it; empty when it reports none. */
  readonly execStart: string;
  /** True when the unit cannot be classified, so it must not be adopted. */
  readonly ambiguous: boolean;
}

/**
 * What the backend could say about a unit name.
 *
 * `absent` is the only answer that lets setup register a unit, so a probe that
 * failed, timed out or answered with nothing readable is `unknown` — never
 * "nobody owns this name".
 */
export type OwnershipProbe =
  | { readonly kind: 'absent' }
  | { readonly kind: 'known'; readonly ownership: ServiceOwnership }
  | { readonly kind: 'unknown'; readonly reason: string };

export type PortState = 'free' | 'occupied' | 'unknown';

export interface TunCapabilityReport {
  readonly platformSupported: boolean;
  readonly deviceReady: boolean | null;
  readonly networkAdmin: boolean | null;
  readonly available: boolean;
  readonly reasons: readonly string[];
}

export interface TunCapabilityDeps {
  readonly platform?: NodeJS.Platform;
  /** Test seams; production checks the device and effective process capabilities. */
  readonly deviceIsCharacter?: () => boolean | null;
  readonly deviceReadableWritable?: () => boolean | null;
  readonly capabilityStatus?: () => string | null;
}

/** Read-only TUN readiness check for the current Linux namespace. */
export function inspectTunCapabilities(deps: TunCapabilityDeps = {}): TunCapabilityReport {
  const platform = deps.platform ?? process.platform;
  const reasons: string[] = [];
  const platformSupported = platform === 'linux';
  if (!platformSupported) reasons.push('TUN capability checks are supported only on Linux');

  let deviceReady: boolean | null;
  if (deps.deviceIsCharacter !== undefined) {
    deviceReady = deps.deviceIsCharacter();
  } else {
    try {
      deviceReady = lstatSync('/dev/net/tun').isCharacterDevice();
    } catch (error) {
      deviceReady = (error as NodeJS.ErrnoException).code === 'ENOENT' ? false : null;
    }
  }
  if (deviceReady === false) reasons.push('/dev/net/tun is missing or is not a character device');
  if (deviceReady === null) reasons.push('/dev/net/tun could not be inspected');

  if (deviceReady === true) {
    let access: boolean | null;
    if (deps.deviceReadableWritable !== undefined) {
      access = deps.deviceReadableWritable();
    } else {
      try {
        accessSync('/dev/net/tun', fsConstants.R_OK | fsConstants.W_OK);
        access = true;
      } catch (error) {
        access = (error as NodeJS.ErrnoException).code === 'EACCES' ? false : null;
      }
    }
    if (access === false) {
      deviceReady = false;
      reasons.push('/dev/net/tun is not readable and writable by this process');
    } else if (access === null) {
      deviceReady = null;
      reasons.push('/dev/net/tun access could not be verified');
    }
  }

  let networkAdmin: boolean | null = null;
  let status: string | null;
  if (deps.capabilityStatus !== undefined) {
    status = deps.capabilityStatus();
  } else {
    try {
      status = readFileSync('/proc/self/status', 'utf8');
    } catch {
      status = null;
    }
  }
  if (status !== null) {
    const match = /^CapEff:\s*([0-9a-f]+)\s*$/im.exec(status);
    if (match !== null) {
      const effective = BigInt(`0x${match[1]}`);
      networkAdmin = (effective & (1n << 12n)) !== 0n;
    }
  }
  if (networkAdmin === false) reasons.push('the process lacks CAP_NET_ADMIN in this environment');
  if (networkAdmin === null) reasons.push('CAP_NET_ADMIN could not be verified from /proc/self/status');

  const available = platformSupported && deviceReady === true && networkAdmin === true;
  return { platformSupported, deviceReady, networkAdmin, available, reasons };
}

/**
 * Execute a probe command for real.
 *
 * A default that reports "did not run" would make every host look unsupported
 * (and every unit look unowned), which is the silent-assembly failure this
 * repository's rules call out: the probe has to actually execute when no test
 * seam is supplied.
 */
export function runCommand(
  argv: readonly string[],
  options: { readonly inherit?: boolean } = {},
): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  const result = spawnSync(argv[0] as string, argv.slice(1), {
    encoding: 'utf8',
    stdio: options.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    timeout: 20_000,
  });
  return Promise.resolve({
    code: result.error !== undefined ? null : result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  });
}

export interface PreflightDeps {
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly nodeVersion?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly osReleasePath?: string;
  readonly read?: (path: string) => string;
  readonly exists?: (path: string) => boolean;
  readonly listDir?: (path: string) => readonly string[];
  /** `npm --version` and `systemctl show` both go through this seam. */
  readonly run?: (argv: readonly string[]) => Promise<{ code: number; stdout: string }>;
}

/**
 * File and directory names only the retired direct-write runtime created.
 *
 * A managed instance uses `instance.json`, `state/`, `profiles/`, `runtime/`
 * and `bin/`, so these names never appear in a managed instance by design — their
 * presence means old data, which this release neither reads nor removes.
 */
export const LEGACY_ARTIFACT_NAMES = ['config.yaml', 'clashtui.db', 'mihomo'] as const;

/** The retired runtime's config root, used only so setup can leave it alone. */
export function legacyConfigRoot(
  env: Readonly<Record<string, string | undefined>>,
): string {
  const xdg = env['XDG_CONFIG_HOME'];
  const base = xdg !== undefined && xdg.startsWith('/')
    ? xdg
    : env['HOME'] !== undefined && env['HOME'] !== ''
      ? `${env['HOME']}/.config`
      : '';
  return base === '' ? '' : `${base}/clashtui`;
}

/**
 * Retired-runtime names inside one directory. Read-only: this lists names and
 * never opens a file, so it is safe to call on a directory about to be refused.
 */
export function legacyArtifactsIn(
  dir: string,
  exists: (path: string) => boolean = (path) => existsSync(path),
): string[] {
  if (dir === '') return [];
  const base = dir.replace(/\/+$/, '');
  return LEGACY_ARTIFACT_NAMES.map((name) => `${base}/${name}`).filter((path) => exists(path));
}

/**
 * Legacy artifacts visible in the old config root and in a candidate directory.
 * This is the *reporting* view: old files elsewhere on the host are something to
 * tell the user about, not a reason to stop a setup that targets another path.
 */
export function findLegacyArtifacts(
  env: Readonly<Record<string, string | undefined>>,
  options: { readonly target?: string; readonly exists?: (path: string) => boolean } = {},
): string[] {
  const exists = options.exists ?? ((path: string) => existsSync(path));
  const found: string[] = [];
  for (const root of [legacyConfigRoot(env), options.target ?? '']) {
    for (const path of legacyArtifactsIn(root, exists)) {
      if (!found.includes(path)) found.push(path);
    }
  }
  return found;
}

export interface HostReport {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly nodeVersion: string;
  readonly nodeMajor: number;
  readonly npmVersion: string | null;
  readonly os: OsRelease;
  readonly systemd: boolean;
  readonly openrc: boolean;
  /** `external` means setup can use the foreground launcher added by task 3.2. */
  readonly serviceManager: ServiceManagerCapability;
  /** The default managed instance roots that already hold an instance.json. */
  readonly existingInstances: readonly string[];
  /** Old-runtime files found on this host; reported, never read or deleted. */
  readonly legacyFiles: readonly string[];
  readonly missing: readonly MissingRequirement[];
  readonly supported: boolean;
}

/** Stable, human-readable text for each unmet requirement. */
export function describeMissing(
  report: HostReport,
  missing: readonly MissingRequirement[] = report.missing,
): readonly string[] {
  return missing.map((code) => {
    switch (code) {
      case 'linux':
        return `operating system: expected Linux, found '${report.platform}'`;
      case 'architecture':
        return `architecture: expected amd64 or arm64, found '${report.arch}'`;
      case 'node':
        return `Node.js: expected ${MIN_NODE_MAJOR} or newer, found ${report.nodeVersion}`;
      case 'npm':
        return 'npm: not runnable from this process';
    }
  });
}

/** Parse `/etc/os-release` far enough to classify conservatively. */
export function parseOsRelease(text: string): OsRelease {
  const fields = new Map<string, string>();
  for (const line of text.split('\n')) {
    const match = /^([A-Z_]+)=("([^"]*)"|'([^']*)'|([^#]*))$/.exec(line.trim());
    if (match === null) continue;
    const value = match[3] ?? match[4] ?? match[5] ?? '';
    fields.set(match[1]!, value.trim());
  }
  return {
    id: fields.get('ID') ?? '',
    idLike: (fields.get('ID_LIKE') ?? '').split(/\s+/).filter((part) => part !== ''),
    prettyName: fields.get('PRETTY_NAME') ?? '',
    versionId: fields.get('VERSION_ID') ?? '',
  };
}

/** Node's `process.arch` to the release's architecture names. */
export function normalizeArch(arch: string): string {
  if (arch === 'x64') return 'amd64';
  if (arch === 'arm64') return 'arm64';
  return arch;
}

export function nodeMajorOf(version: string): number {
  const match = /^v?(\d+)/.exec(version.trim());
  return match === null ? 0 : Number(match[1]);
}

/** The parent directory that holds managed instances. */
export function defaultInstancesDir(
  env: Readonly<Record<string, string | undefined>>,
): string {
  const base = env['XDG_DATA_HOME'] ?? (env['HOME'] === undefined ? '' : `${env['HOME']}/.local/share`);
  return base === '' ? '' : `${base}/clashtui`;
}

/** `systemctl show` output for one unit; `absent` only when the name is free. */
export async function readOwnership(
  unit: string,
  run: NonNullable<PreflightDeps['run']>,
): Promise<OwnershipProbe> {
  let result: { code: number; stdout: string };
  try {
    result = await run([
      'systemctl',
      'show',
      unit,
      '--no-page',
      '--property=LoadState',
      '--property=ActiveState',
      '--property=UnitFileState',
      '--property=MainPID',
      '--property=ExecStart',
    ]);
  } catch (error) {
    return { kind: 'unknown', reason: error instanceof Error ? error.message : String(error) };
  }
  // A failed probe says nothing about the name: `systemctl` may be missing,
  // refuse the query or time out, and each of those would otherwise read as
  // "nobody owns this unit" and let setup register over it.
  if (result.code !== 0) {
    return { kind: 'unknown', reason: `systemctl show ${unit} exited ${String(result.code)}` };
  }
  const fields = new Map<string, string>();
  for (const line of result.stdout.split('\n')) {
    const index = line.indexOf('=');
    if (index > 0) fields.set(line.slice(0, index), line.slice(index + 1));
  }
  const loadState = fields.get('LoadState') ?? '';
  if (loadState === '') {
    return { kind: 'unknown', reason: `systemctl show ${unit} reported no LoadState` };
  }
  if (loadState === 'not-found') return { kind: 'absent' };
  const activeState = fields.get('ActiveState') ?? '';
  const unitFileState = fields.get('UnitFileState') ?? '';
  const mainPid = Number(fields.get('MainPID') ?? '0');
  return {
    kind: 'known',
    ownership: {
      unit,
      loadState,
      activeState,
      unitFileState,
      mainPid: Number.isFinite(mainPid) ? mainPid : 0,
      execStart: unescapeSystemdValue(fields.get('ExecStart') ?? ''),
      // A unit that is running but not enabled, or whose load state is anything
      // other than a plain `loaded`, may belong to another tool: the setup must
      // refuse to adopt it rather than assume it created it.
      ambiguous:
        loadState === 'masked'
        || (activeState === 'active' && unitFileState === '')
        || (activeState === 'active' && !['enabled', 'static', 'enabled-runtime'].includes(unitFileState)),
    },
  };
}

/** systemd prints non-printable and space characters in property values as `\xNN`. */
function unescapeSystemdValue(value: string): string {
  return value.replace(/\\x([0-9a-fA-F]{2})/g, (_match, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

function bindProbe(port: number, host: string): Promise<PortState> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', (error: NodeJS.ErrnoException) => {
      // Only an existing listener is an answer; a refused or unsupported bind
      // leaves the port's state unknown, and unknown must not read as free.
      resolve(error.code === 'EADDRINUSE' ? 'occupied' : 'unknown');
    });
    server.listen({ port, host, exclusive: true }, () => {
      server.close(() => resolve('free'));
    });
  });
}

/**
 * Whether anything on this host already listens on `port`.
 *
 * Binding and immediately releasing is the only probe that sees a listener
 * regardless of the address it chose, and it leaves nothing behind: no file,
 * no service, no lasting socket. A privileged port or an unusable stack
 * answers `unknown`, which the caller must treat as a conflict rather than as
 * permission to proceed.
 */
export async function probePort(port: number): Promise<PortState> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return 'unknown';
  const ipv4 = await bindProbe(port, '0.0.0.0');
  if (ipv4 === 'occupied') return 'occupied';
  const ipv6 = await bindProbe(port, '::');
  if (ipv6 === 'occupied') return 'occupied';
  return ipv4 === 'free' && ipv6 === 'free' ? 'free' : 'unknown';
}

/**
 * Detect the host without writing, creating, registering or stopping anything.
 *
 * Every failure mode is a *reported* one: the caller decides what to do, and an
 * unknown value stays unknown instead of becoming a default.
 */
export async function detectHost(deps: PreflightDeps = {}): Promise<HostReport> {
  const platform = deps.platform ?? process.platform;
  const arch = normalizeArch(deps.arch ?? process.arch);
  const nodeVersion = deps.nodeVersion ?? process.versions.node;
  const env = deps.env ?? (process.env as Record<string, string | undefined>);
  const read = deps.read ?? ((path: string) => readFileSync(path, 'utf8'));
  const exists = deps.exists ?? ((path: string) => existsSync(path));
  const listDir = deps.listDir ?? ((path: string) => readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name));
  const run =
    deps.run ??
    (async (argv: readonly string[]) => {
      const outcome = await runCommand(argv);
      return { code: outcome.code ?? 1, stdout: outcome.stdout };
    });

  let os: OsRelease = { id: '', idLike: [], prettyName: '', versionId: '' };
  try {
    os = parseOsRelease(read(deps.osReleasePath ?? '/etc/os-release'));
  } catch {
    // Distribution metadata is display context, not an installation gate.
  }

  const systemd = exists('/run/systemd/system');
  const openrc = exists('/run/openrc/softlevel');
  const serviceManager: ServiceManagerCapability = systemd
    ? 'systemd'
    : openrc
      ? 'openrc'
      : 'external';

  let npmVersion: string | null = null;
  try {
    const npm = await run(['npm', '--version']);
    npmVersion = npm.code === 0 ? npm.stdout.trim() || null : null;
  } catch {
    npmVersion = null;
  }

  const dir = defaultInstancesDir(env);
  const existingInstances: string[] = [];
  if (dir !== '' && exists(dir)) {
    for (const entry of safeReaddir(dir, listDir)) {
      const root = `${dir}/${entry}`;
      if (readInstance(instancePaths(root).instanceFile) !== undefined) {
        existingInstances.push(root);
      }
    }
  }

  const legacyFiles = findLegacyArtifacts(env, { exists });

  const missing: MissingRequirement[] = [];
  if (platform !== 'linux') missing.push('linux');
  if (arch !== 'amd64' && arch !== 'arm64') missing.push('architecture');
  if (nodeMajorOf(nodeVersion) < MIN_NODE_MAJOR) missing.push('node');
  if (npmVersion === null) missing.push('npm');

  return {
    platform,
    arch,
    nodeVersion,
    nodeMajor: nodeMajorOf(nodeVersion),
    npmVersion,
    os,
    systemd,
    openrc,
    serviceManager,
    existingInstances,
    legacyFiles,
    missing,
    supported: missing.length === 0,
  };
}

/** Directory listing that never throws on a partially-created tree. */
function safeReaddir(dir: string, list: NonNullable<PreflightDeps['listDir']>): readonly string[] {
  try {
    return list(dir);
  } catch {
    return [];
  }
}
