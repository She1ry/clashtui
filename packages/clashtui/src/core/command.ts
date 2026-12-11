/**
 * `core status|install|update|rollback` for the v2 daemon (task 7.4 wiring).
 *
 * `CoreMaintenance` owns the verified switch and its journal; this module is the
 * thin command layer the application router dispatches to. It is the only place
 * that decides which release to install and which channel an update follows.
 *
 * Deliberate choices:
 *   - `status` is filesystem-only: no network, no service command, so a status
 *     read can never disturb a running core.
 *   - A channel is explicit for `install` and inherited from the recorded state
 *     for `update`; an alpha core never silently becomes stable.
 *   - A failure is reported as a `CoreMaintenanceResult` with `outcome:
 *     'failed_unchanged'`, never as a thrown error, so the CLI can print the
 *     reason and the exit code still means "nothing changed".
 */

import { randomBytes } from 'node:crypto';

import { newOperationId } from '../config/ids.js';
import {
  CoreMaintenance,
  type CoreMaintenanceResult,
  type CoreServiceControl,
  type CoreStatusView,
} from './maintenance.js';
import type { CoreChannel } from './release.js';
import type { ReleaseSource } from './releases.js';

export interface CoreCommandDeps {
  readonly instanceRoot: string;
  readonly service: CoreServiceControl;
  /** Release feed; absent means install/update report the source as unavailable. */
  readonly releases?: ReleaseSource;
  /** Target architecture, forwarded to asset selection. */
  readonly arch?: string;
  readonly now?: () => Date;
  /** Operation IDs are daemon-local here: core maintenance is not an IPC operation. */
  readonly operationId?: () => string;
}

export interface CoreCommand {
  dispatch(operation: string, body: unknown): Promise<unknown>;
}

function failure(
  code: string,
  message: string,
  extra: { readonly version?: string | null; readonly previousVersion?: string | null } = {},
): CoreMaintenanceResult {
  return {
    outcome: 'failed_unchanged',
    version: extra.version ?? null,
    previousVersion: extra.previousVersion ?? null,
    failure: { code, message },
    journalKept: false,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function channelOf(value: unknown): CoreChannel | null {
  if (value === undefined || value === null) return null;
  if (value === 'stable' || value === 'alpha') return value;
  throw new Error(`unsupported core channel ${JSON.stringify(value)}; use stable or alpha`);
}

function defaultOperationId(): string {
  return newOperationId(randomBytes(8).toString('hex'));
}

export function createCoreCommand(deps: CoreCommandDeps): CoreCommand {
  const maintenance = new CoreMaintenance(deps.instanceRoot, {
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
  const nextOperationId = deps.operationId ?? defaultOperationId;

  const resolveChannel = async (
    operation: string,
    body: unknown,
  ): Promise<CoreChannel | null> => {
    const requested = isRecord(body) ? channelOf(body['channel']) : null;
    if (operation === 'install') return requested ?? 'stable';
    if (requested !== null) return requested;
    const status = maintenance.status();
    // An installed alpha stays alpha; a fresh instance has no channel yet and
    // `install` is the command that picks one explicitly.
    return status.channel ?? 'stable';
  };

  return {
    async dispatch(operation: string, body: unknown): Promise<unknown> {
      if (operation === 'status') {
        return maintenance.status() satisfies CoreStatusView;
      }
      if (operation === 'rollback') {
        return maintenance.rollback({
          operationId: nextOperationId(),
          service: deps.service,
        });
      }
      if (operation === 'install' || operation === 'update') {
        const channel = await resolveChannel(operation, body);
        if (channel === null) {
          return failure('invalid_request', 'install needs a channel: stable or alpha');
        }
        if (deps.releases === undefined) {
          return failure(
            'release_source_unavailable',
            'this build has no release feed assembled; install a core manually and use status/rollback',
          );
        }
        let resolved;
        try {
          resolved = await deps.releases.resolve(channel);
        } catch (error) {
          return failure(
            'release_unavailable',
            error instanceof Error ? error.message : String(error),
          );
        }
        try {
          return await maintenance.install({
            release: resolved.release,
            channel,
            checksums: resolved.checksums,
            ...(deps.arch === undefined ? {} : { arch: deps.arch }),
            download: (url) => deps.releases!.download(url),
            service: deps.service,
            operationId: nextOperationId(),
          });
        } catch (error) {
          // A release that cannot be selected (no Linux asset, digest missing,
          // wrong arch) is a refusal, not a crash: nothing was written.
          return failure(
            typeof (error as { code?: unknown }).code === 'string'
              ? (error as { code: string }).code
              : 'core_install_failed',
            error instanceof Error ? error.message : String(error),
          );
        }
      }
      return failure(
        'unsupported_operation',
        `unknown core operation ${JSON.stringify(operation)}; expected status, install, update or rollback`,
      );
    },
  };
}
