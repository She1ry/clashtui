/**
 * Read-only diagnostics (design §6.4).
 *
 * `doctor` reads state, generations, journals and (optionally) the loopback
 * controller. It never writes a file, runs a script, starts/stops a service or
 * contacts a public endpoint unless a network check was explicitly requested.
 */

import { instancePaths, readInstance } from '../config/instance.js';
import { readStateV2, type StateV2 } from '../config/state-v2.js';
import { listPublishJournals } from './journal.js';
import { loadPreparedGeneration } from './generation.js';
import { ExitIpService, type ExitIpReport } from './exit-ip.js';

export type DoctorStatus = 'ok' | 'warn' | 'fail' | 'skipped';

export interface DoctorCheck {
  readonly id: string;
  readonly status: DoctorStatus;
  readonly summary: string;
  readonly evidence?: Readonly<Record<string, string | number | boolean | null>>;
}

export interface DoctorInput {
  readonly profileId?: string;
  /** Explicit opt-in; the default never touches the public network. */
  readonly network?: boolean;
  readonly proxyAddr?: string;
  readonly allowDirect?: boolean;
  /** Live TUN state, when the caller already knows it. */
  readonly tunEnabled?: boolean;
}

export interface DoctorReport {
  readonly checkedAt: string;
  readonly readOnly: true;
  readonly networkChecked: boolean;
  readonly checks: readonly DoctorCheck[];
  readonly exitIp: ExitIpReport | null;
}

export interface DoctorDeps {
  readonly now?: () => Date;
  readonly client?: {
    getMode(): Promise<string>;
  };
  readonly exitIp?: ExitIpService;
}

export class DoctorService {
  readonly instanceRoot: string;
  private readonly deps: DoctorDeps;

  constructor(instanceRoot: string, deps: DoctorDeps = {}) {
    this.instanceRoot = instanceRoot;
    this.deps = deps;
  }

  async run(input: DoctorInput = {}): Promise<DoctorReport> {
    const now = this.deps.now === undefined ? new Date() : this.deps.now();
    const checks: DoctorCheck[] = [];
    const paths = instancePaths(this.instanceRoot);

    const instance = (() => {
      try {
        return readInstance(paths.instanceFile);
      } catch (error) {
        checks.push({
          id: 'instance',
          status: 'fail',
          summary: `instance.json is corrupt: ${
            error instanceof Error ? error.message : String(error)
          }`,
        });
        return undefined;
      }
    })();
    if (instance === undefined && checks.length === 0) {
      checks.push({
        id: 'instance',
        status: 'fail',
        summary: 'instance.json is missing; run an explicit setup first',
      });
    } else if (instance !== undefined) {
      checks.push({
        id: 'instance',
        status: 'ok',
        summary: `instance schema ${String(instance.schemaVersion)} (${instance.backend})`,
      });
    }

    let state: StateV2 | undefined;
    try {
      state = readStateV2(paths.currentStateFile);
    } catch (error) {
      checks.push({
        id: 'state',
        status: 'fail',
        summary: `state/current.json is corrupt: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    }
    if (state === undefined && checks.every((entry) => entry.id !== 'state')) {
      checks.push({
        id: 'state',
        status: 'fail',
        summary: 'state/current.json is missing (reads never initialize it)',
      });
    } else if (state !== undefined) {
      checks.push({
        id: 'state',
        status: 'ok',
        summary: `state revision ${String(state.revision)} with ${String(
          Object.keys(state.profiles).length,
        )} profile(s)`,
      });
      const profileId = input.profileId ?? state.activeProfileId;
      const profile =
        profileId === null ? undefined : state.profiles[profileId];
      if (profile === undefined) {
        checks.push({
          id: 'profile',
          status: 'warn',
          summary:
            profileId === null
              ? 'no active profile is selected'
              : `profile ${profileId} is not present`,
        });
      } else {
        checks.push({
          id: 'profile',
          status: 'ok',
          summary: `profile ${profile.name}: source ${profile.source.kind}, revision ${String(profile.sourceRevision)}`,
          evidence: {
            savedGeneration: profile.saved?.generationId ?? null,
            applyState: profile.apply.kind,
          },
        });
        if (profile.saved !== null) {
          try {
            const prepared = loadPreparedGeneration(
              this.instanceRoot,
              profile.saved.generationId,
            );
            checks.push({
              id: 'generation',
              status: 'ok',
              summary: `saved generation is complete (${String(
                prepared.manifest.counts.rules,
              )} rules)`,
            });
          } catch (error) {
            checks.push({
              id: 'generation',
              status: 'fail',
              summary: `saved generation is unusable: ${
                error instanceof Error ? error.message : String(error)
              }`,
            });
          }
        } else {
          checks.push({
            id: 'generation',
            status: 'warn',
            summary: 'the profile has no saved generation yet',
          });
        }
        if (
          profile.apply.kind === 'recovery_required' ||
          profile.apply.kind === 'unconfirmed'
        ) {
          checks.push({
            id: 'apply',
            status: profile.apply.kind === 'recovery_required' ? 'fail' : 'warn',
            summary: `last apply state: ${profile.apply.kind}`,
          });
        } else if (
          profile.apply.kind === 'pending_restart' ||
          profile.apply.kind === 'saved_pending_start'
        ) {
          checks.push({
            id: 'apply',
            status: 'warn',
            summary: `last apply state: ${profile.apply.kind} (needs an explicit restart/start)`,
          });
        } else {
          checks.push({
            id: 'apply',
            status: 'ok',
            summary: `last apply state: ${profile.apply.kind}`,
          });
        }
        const schedule = profile.schedule;
        if (!schedule.enabled) {
          checks.push({
            id: 'schedule',
            status: 'ok',
            summary: 'refresh schedule is disabled',
          });
        } else {
          const due =
            schedule.nextDueAt === null
              ? null
              : Date.parse(schedule.nextDueAt);
          checks.push({
            id: 'schedule',
            status:
              due !== null && due < now.getTime() - 3_600_000 ? 'warn' : 'ok',
            summary:
              schedule.nextDueAt === null
                ? 'refresh schedule has no due time yet'
                : `next refresh ${schedule.nextDueAt}`,
            evidence: {
              lastSuccessAt: schedule.lastSuccessAt,
              failureCount: schedule.failureCount,
            },
          });
        }
      }
    }

    let journals = 0;
    try {
      journals = listPublishJournals(this.instanceRoot).length;
    } catch {
      journals = 0;
    }
    checks.push({
      id: 'recovery',
      status: journals === 0 ? 'ok' : 'fail',
      summary:
        journals === 0
          ? 'no unresolved publish journals'
          : `${String(journals)} unresolved publish journal(s); writes are blocked until recovery`,
    });

    if (this.deps.client === undefined) {
      checks.push({
        id: 'controller',
        status: 'skipped',
        summary: 'no controller client was provided',
      });
    } else {
      try {
        const mode = await this.deps.client.getMode();
        checks.push({
          id: 'controller',
          status: 'ok',
          summary: `controller API reachable (mode ${mode})`,
        });
      } catch (error) {
        checks.push({
          id: 'controller',
          status: 'warn',
          summary: `controller API unreachable: ${
            error instanceof Error ? error.message : String(error)
          }`,
        });
      }
    }

    let exitIp: ExitIpReport | null = null;
    if (input.network !== true) {
      checks.push({
        id: 'network',
        status: 'skipped',
        summary: 'public network checks are opt-in and were not requested',
      });
    } else if (this.deps.exitIp === undefined) {
      checks.push({
        id: 'network',
        status: 'skipped',
        summary: 'no exit-IP checker was provided',
      });
    } else {
      try {
        exitIp = await this.deps.exitIp.check({
          ...(input.proxyAddr === undefined ? {} : { proxyAddr: input.proxyAddr }),
          ...(input.allowDirect === undefined
            ? {}
            : { allowDirect: input.allowDirect }),
        });
        if (exitIp.transport === 'direct') {
          checks.push({
            id: 'network',
            status: 'warn',
            summary: input.tunEnabled === true
              ? 'direct check under TUN: not using an explicit proxy; this is not proof of the proxy exit'
              : 'direct check (explicitly allowed): not proof of the proxy exit',
          });
        } else if (exitIp.ip !== null && exitIp.consistent !== false) {
          checks.push({
            id: 'network',
            status: 'ok',
            summary: `exit IP ${exitIp.ip} (${String(exitIp.sources.length)} sources)`,
          });
        } else {
          checks.push({
            id: 'network',
            status: 'fail',
            summary:
              exitIp.consistent === false
                ? 'exit sources disagree; no exit IP is reported'
                : 'no source returned a usable exit IP',
          });
        }
      } catch (error) {
        checks.push({
          id: 'network',
          status: 'warn',
          summary: `exit check did not run: ${
            error instanceof Error ? error.message : String(error)
          }`,
        });
      }
    }

    return {
      checkedAt: now.toISOString(),
      readOnly: true,
      networkChecked: input.network === true,
      checks,
      exitIp,
    };
  }
}
