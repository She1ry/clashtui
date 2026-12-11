/**
 * Background-safe service adapter (task 7.2).
 *
 * Fixed argv only, never a shell. Unprivileged calls use `sudo -n`, which can
 * never wait for a password: a denied policy becomes `needs_administration`.
 * Installing/removing a unit is an explicit administration action.
 */

import { runProcess } from '../config/process.js';
import type { CoreBackend } from '../config/instance.js';
import {
  serviceInstallCommands,
  serviceRemoveCommands,
} from './units.js';

export type BackgroundOperation = 'start' | 'stop' | 'restart' | 'status';

export interface CommandResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export type CommandRunner = (
  program: string,
  args: readonly string[],
) => Promise<CommandResult>;

export class ServiceAdminError extends Error {
  readonly code:
    | 'needs_administration'
    | 'invalid_service_name'
    | 'invalid_operation'
    | 'service_failed';
  constructor(code: ServiceAdminError['code'], message: string) {
    super(message);
    this.name = 'ServiceAdminError';
    this.code = code;
  }
}

export interface BackgroundServiceDeps {
  readonly backend: CoreBackend;
  readonly serviceName: string;
  readonly isRoot?: () => boolean;
  readonly runner?: CommandRunner;
  readonly sudoPath?: string;
}

const SERVICE_PATTERN = /^[A-Za-z0-9_.@-]+$/;

function defaultRunner(program: string, args: readonly string[]): Promise<CommandResult> {
  return runProcess({ program, args, timeoutMs: 30_000 }).then((result) => ({
    code: result.timedOut || result.cancelled ? null : result.exitCode,
    stdout: result.stdout.toString('utf8'),
    stderr: result.stderr.toString('utf8'),
    timedOut: result.timedOut,
  }));
}

function commandFor(
  backend: CoreBackend,
  serviceName: string,
  operation: BackgroundOperation,
): { program: string; args: string[] } {
  if (backend === 'systemd') {
    return {
      program: 'systemctl',
      args: [operation, `${serviceName}.service`],
    };
  }
  return { program: 'rc-service', args: [serviceName, operation] };
}

function isPermissionFailure(result: CommandResult): boolean {
  return /password|not allowed|sudoers|permission denied|a terminal is required/i.test(
    `${result.stdout}\n${result.stderr}`,
  );
}

export class BackgroundService {
  private readonly deps: BackgroundServiceDeps;

  constructor(deps: BackgroundServiceDeps) {
    if (!SERVICE_PATTERN.test(deps.serviceName)) {
      throw new ServiceAdminError(
        'invalid_service_name',
        `invalid service name ${JSON.stringify(deps.serviceName)}`,
      );
    }
    this.deps = deps;
  }

  private async run(
    program: string,
    args: readonly string[],
  ): Promise<CommandResult> {
    const runner = this.deps.runner ?? defaultRunner;
    const isRoot = this.deps.isRoot === undefined ? process.getuid?.() === 0 : this.deps.isRoot();
    if (isRoot) return runner(program, args);
    return runner(this.deps.sudoPath ?? 'sudo', ['-n', program, ...args]);
  }

  async control(operation: BackgroundOperation): Promise<CommandResult> {
    if (!['start', 'stop', 'restart', 'status'].includes(operation)) {
      throw new ServiceAdminError(
        'invalid_operation',
        `unsupported service operation ${JSON.stringify(operation)}`,
      );
    }
    const command = commandFor(this.deps.backend, this.deps.serviceName, operation);
    const result = await this.run(command.program, command.args);
    if (result.code !== 0) {
      if (isPermissionFailure(result)) {
        throw new ServiceAdminError(
          'needs_administration',
          `administrator permission is required to ${operation} ${this.deps.serviceName}; configure the exact sudoers rule from docs/INSTALL-LINUX.md`,
        );
      }
      throw new ServiceAdminError(
        'service_failed',
        `${command.program} ${operation} exited with ${String(result.code)}: ${result.stderr.trim().slice(0, 400)}`,
      );
    }
    return result;
  }

  /**
   * The PID the backend reports for this unit, or `null` when it cannot say.
   *
   * Read-only and unprivileged on purpose: `systemctl show` never needs sudo, so
   * this probe must not fail just because no sudoers rule exists for it. An
   * inactive unit reports 0, which becomes `null` — "the backend owns no
   * process" rather than "pid 0".
   */
  async mainPid(): Promise<number | null> {
    if (this.deps.backend !== 'systemd') return null;
    const runner = this.deps.runner ?? defaultRunner;
    let result: CommandResult;
    try {
      result = await runner('systemctl', [
        'show',
        '-p',
        'MainPID',
        '--value',
        `${this.deps.serviceName}.service`,
      ]);
    } catch {
      return null;
    }
    if (result.code !== 0) return null;
    const value = Number(result.stdout.trim());
    return Number.isInteger(value) && value > 0 ? value : null;
  }

  async install(input: { readonly allowAdministration: boolean }): Promise<void> {
    if (input.allowAdministration !== true) {
      throw new ServiceAdminError(
        'needs_administration',
        'installing a service requires an explicit administration action',
      );
    }
    for (const command of serviceInstallCommands(
      this.deps.backend,
      this.deps.serviceName,
    )) {
      const program = command[0];
      if (program === undefined) continue;
      const result = await this.run(program, command.slice(1));
      if (result.code !== 0) {
        throw new ServiceAdminError(
          'service_failed',
          `${program} failed with ${String(result.code)}: ${result.stderr.trim().slice(0, 400)}`,
        );
      }
    }
  }

  async remove(input: { readonly allowAdministration: boolean }): Promise<void> {
    if (input.allowAdministration !== true) {
      throw new ServiceAdminError(
        'needs_administration',
        'removing a service requires an explicit administration action',
      );
    }
    for (const command of serviceRemoveCommands(
      this.deps.backend,
      this.deps.serviceName,
    )) {
      const program = command[0];
      if (program === undefined) continue;
      const result = await this.run(program, command.slice(1));
      if (result.code !== 0) {
        throw new ServiceAdminError(
          'service_failed',
          `${program} failed with ${String(result.code)}: ${result.stderr.trim().slice(0, 400)}`,
        );
      }
    }
  }
}
