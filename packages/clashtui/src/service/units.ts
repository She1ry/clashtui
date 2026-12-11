/**
 * Native unit generation for the v2 manager/core pair (tasks 7.1).
 *
 * The two services are independent: neither unit references the other through
 * Requires/BindsTo/PartOf or an OpenRC dependency, so stopping or upgrading the
 * manager never stops the core. System units run under multi-user.target (or the
 * default OpenRC runlevel) and survive SSH logout. OpenRC templates never call
 * systemd commands.
 */

import type { CoreBackend } from '../config/instance.js';

export type ServiceRole = 'manager' | 'core';

export interface UnitRequest {
  readonly role: ServiceRole;
  readonly serviceName: string;
  readonly user: string;
  readonly instanceRoot: string;
  readonly execPath: string;
  readonly args: readonly string[];
  readonly description?: string;
  /** Manager-only XDG runtime directory, normally /run/user/<uid>. */
  readonly runtimeDir?: string;
  /** Manager-only numeric UID used for the user-runtime-dir dependency. */
  readonly uid?: number;
}

const SERVICE_PATTERN = /^[A-Za-z0-9_.@-]+$/;
const USER_PATTERN = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/;

export class UnitError extends Error {
  readonly code:
    | 'invalid_service_name'
    | 'invalid_user'
    | 'invalid_path'
    | 'invalid_argument';
  constructor(code: UnitError['code'], message: string) {
    super(message);
    this.name = 'UnitError';
    this.code = code;
  }
}

function assertToken(value: string, label: string): string {
  if (!SERVICE_PATTERN.test(value)) {
    throw new UnitError(
      'invalid_argument',
      `${label} must match ${SERVICE_PATTERN.source}: ${JSON.stringify(value)}`,
    );
  }
  return value;
}

function assertPath(value: string, label: string): string {
  if (
    !value.startsWith('/') ||
    value.includes('\n') ||
    value.includes('\r') ||
    value.includes('\0')
  ) {
    throw new UnitError(
      'invalid_path',
      `${label} must be an absolute path without control characters`,
    );
  }
  return value;
}

function validate(request: UnitRequest): void {
  if (!SERVICE_PATTERN.test(request.serviceName)) {
    throw new UnitError(
      'invalid_service_name',
      `invalid service name ${JSON.stringify(request.serviceName)}`,
    );
  }
  if (!USER_PATTERN.test(request.user)) {
    throw new UnitError('invalid_user', `invalid user ${JSON.stringify(request.user)}`);
  }
  assertPath(request.execPath, 'execPath');
  assertPath(request.instanceRoot, 'instanceRoot');
  if (request.runtimeDir !== undefined) {
    assertPath(request.runtimeDir, 'runtimeDir');
  }
  if (request.uid !== undefined && (!Number.isInteger(request.uid) || request.uid < 0)) {
    throw new UnitError('invalid_user', `invalid numeric uid ${String(request.uid)}`);
  }
  for (const arg of request.args) {
    if (arg.includes('\n') || arg.includes('\r') || arg.includes('\0')) {
      throw new UnitError('invalid_argument', 'unit arguments must be single-line');
    }
  }
}

/** systemd escapes `%` and quotes; paths here are already validated. */
function systemdArgList(args: readonly string[]): string {
  return args
    .map((arg) => `"${arg.replaceAll('%', '%%').replaceAll('"', '\\"')}"`)
    .join(' ');
}

export function renderSystemdUnit(request: UnitRequest): string {
  validate(request);
  const description =
    request.description ??
    `${request.role === 'manager' ? 'clashtui manager' : 'Mihomo core'} (${request.serviceName})`;
  const readWrite =
    request.role === 'manager'
      ? [
          `${request.instanceRoot}/state`,
          `${request.instanceRoot}/profiles`,
          `${request.instanceRoot}/generations`,
          `${request.instanceRoot}/operations`,
          `${request.instanceRoot}/transactions`,
          `${request.instanceRoot}/logs`,
          `${request.instanceRoot}/run`,
          `${request.instanceRoot}/runtime`,
          `${request.instanceRoot}/locks`,
          `${request.instanceRoot}/bin`,
          ...(request.runtimeDir === undefined ? [] : [`-${request.runtimeDir}/clashtui`]),
        ].join(' ')
      : `${request.instanceRoot}/runtime`;
  const runtimeDependency =
    request.role === 'manager' && request.uid !== undefined
      ? ` user-runtime-dir@${String(request.uid)}.service`
      : '';
  return [
    '[Unit]',
    `Description=${description}`,
    'Documentation=https://github.com/blackbelt-technology/clashtui',
    `After=network-online.target${runtimeDependency}`,
    `Wants=network-online.target${runtimeDependency}`,
    '',
    '[Service]',
    'Type=simple',
    `User=${request.user}`,
    `Group=${request.user}`,
    ...(request.role === 'manager' && request.runtimeDir !== undefined
      ? [`Environment=XDG_RUNTIME_DIR=${request.runtimeDir}`]
      : []),
    `WorkingDirectory=${request.instanceRoot}`,
    `ExecStart="${request.execPath.replaceAll('%', '%%').replaceAll('"', '\\"')}" ${systemdArgList(request.args)}`.trimEnd(),
    'Restart=on-failure',
    'RestartSec=2',
    'PrivateTmp=true',
    'ProtectSystem=strict',
    'ProtectHome=read-only',
    ...(request.role === 'core' ? ['AmbientCapabilities=CAP_NET_ADMIN CAP_NET_RAW'] : []),
    `ReadWritePaths=${readWrite}`,
    'LimitNOFILE=65536',
    '',
    '[Install]',
    'WantedBy=multi-user.target',
    '',
  ].join('\n');
}

function openRcQuote(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

export function renderOpenRcService(request: UnitRequest): string {
  validate(request);
  const description =
    request.description ??
    `${request.role === 'manager' ? 'clashtui manager' : 'Mihomo core'} (${request.serviceName})`;
  const pidfile = `${request.instanceRoot}/run/${request.serviceName}.pid`;
  return [
    '#!/sbin/openrc-run',
    `description=${openRcQuote(description)}`,
    `command_user=${openRcQuote(request.user)}`,
    `directory=${openRcQuote(request.instanceRoot)}`,
    `command=${openRcQuote(request.execPath)}`,
    `command_args=${openRcQuote(request.args.join(' '))}`,
    `pidfile=${openRcQuote(pidfile)}`,
    'command_background="yes"',
    'rc_ulimit="-n 65536"',
    '',
    'depend() {',
    '  need net',
    '  after network-online',
    '}',
    '',
  ].join('\n');
}

/** Explicit lifecycle for both backends; no cascading stop of the other role. */
export function serviceInstallCommands(
  backend: CoreBackend,
  serviceName: string,
): readonly string[][] {
  assertToken(serviceName, 'serviceName');
  if (backend === 'systemd') {
    return [
      ['systemctl', 'daemon-reload'],
      ['systemctl', 'enable', '--now', `${serviceName}.service`],
    ];
  }
  return [
    ['rc-update', 'add', serviceName, 'default'],
    ['rc-service', serviceName, 'start'],
  ];
}

export function serviceRemoveCommands(
  backend: CoreBackend,
  serviceName: string,
): readonly string[][] {
  assertToken(serviceName, 'serviceName');
  if (backend === 'systemd') {
    return [
      ['systemctl', 'disable', '--now', `${serviceName}.service`],
    ];
  }
  return [
    ['rc-service', serviceName, 'stop'],
    ['rc-update', 'del', serviceName, 'default'],
  ];
}

/** Exact NOPASSWD rules; no wildcards, globs or shell wrappers. */
export function sudoersRules(
  backend: CoreBackend,
  serviceName: string,
  sudoersPath = '/usr/bin/systemctl',
): readonly string[] {
  assertToken(serviceName, 'serviceName');
  const unit = `${serviceName}.service`;
  if (backend === 'systemd') {
    return [
      `ALL ALL=(root) NOPASSWD: ${sudoersPath} start ${unit}`,
      `ALL ALL=(root) NOPASSWD: ${sudoersPath} stop ${unit}`,
      `ALL ALL=(root) NOPASSWD: ${sudoersPath} restart ${unit}`,
      `ALL ALL=(root) NOPASSWD: ${sudoersPath} status ${unit}`,
    ];
  }
  return [
    `ALL ALL=(root) NOPASSWD: /sbin/rc-service ${serviceName} start`,
    `ALL ALL=(root) NOPASSWD: /sbin/rc-service ${serviceName} stop`,
    `ALL ALL=(root) NOPASSWD: /sbin/rc-service ${serviceName} restart`,
    `ALL ALL=(root) NOPASSWD: /sbin/rc-service ${serviceName} status`,
  ];
}
