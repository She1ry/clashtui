/**
 * Application use case: apply one Mihomo profile.
 *
 * This is the injectable boundary between the domain steps and their adapters:
 *
 *   build candidate -> run stages -> serialize -> deploy transaction
 *                   -> record outcome -> rollback preparation on failure
 *
 * The CLI/TUI adapter (`profile/apply.ts`) supplies the config lock, provider
 * snapshot, `deployLockedBytes` + `createMihomoCallbacks` (the single reload
 * flow) and the last-applied record. Tests and the v2 publisher can supply
 * different adapters without reimplementing the order, the failure
 * classification or the rollback wrapping.
 */

import {
  ApplyFailure,
  ApplyStatus,
  type DeployOutcome,
  type Fingerprint,
} from '../extensions/deploy.js';

/** Steps that produce the candidate; each may fail before any write. */
export interface CandidateSteps {
  build(): Promise<Record<string, unknown>>;
  stage(candidate: Record<string, unknown>): Promise<Record<string, unknown>>;
  serialize(candidate: Record<string, unknown>): Uint8Array;
}

/** Request for one apply. */
export interface MihomoApplyRequest {
  readonly profileName: string;
  /** Fingerprint of comparable fields, computed from the prepared candidate. */
  readonly fingerprintOf: (candidate: Record<string, unknown>) => Fingerprint;
  /** Bytes captured under the lock before candidate preparation. */
  readonly expectedLive?: Uint8Array;
  readonly steps: CandidateSteps;
}

/** Adapters the use case depends on. */
export interface MihomoApplyPorts {
  readonly deploy: (input: {
    readonly bytes: Uint8Array;
    readonly fingerprint: Fingerprint;
    readonly expectedLive?: Uint8Array;
    readonly persist: () => Promise<void>;
  }) => Promise<DeployOutcome>;
  /** Persist the selected profile only after a confirmed reload. */
  readonly persist: () => Promise<void>;
  readonly recordOutcome: (outcome: {
    readonly status: ApplyStatus;
    readonly switchConfirmed?: boolean;
    readonly candidate?: Record<string, unknown>;
  }) => void;
  /** Restore provider resources prepared outside the generation. */
  readonly rollbackPreparation: () => { readonly message: string } | undefined;
}

export interface MihomoApplyResult {
  readonly status: ApplyStatus;
  readonly switchConfirmed: boolean;
  readonly candidate: Record<string, unknown>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Run the apply use case.
 *
 * Failure classification is preserved: a deploy failure records its own status
 * (or `failed_unchanged` for non-deploy errors) and is rethrown unchanged; a
 * provider-rollback problem is reported *in addition to* the original failure,
 * never instead of it.
 */
export async function runMihomoApply(
  request: MihomoApplyRequest,
  ports: MihomoApplyPorts,
): Promise<MihomoApplyResult> {
  try {
    let candidate = await request.steps.build();
    candidate = await request.steps.stage(candidate);

    let outcome: DeployOutcome;
    try {
      outcome = await ports.deploy({
        bytes: request.steps.serialize(candidate),
        fingerprint: request.fingerprintOf(candidate),
        ...(request.expectedLive === undefined
          ? {}
          : { expectedLive: request.expectedLive }),
        persist: ports.persist,
      });
    } catch (error) {
      ports.recordOutcome({
        status:
          error instanceof ApplyFailure
            ? error.status
            : ApplyStatus.FailedUnchanged,
      });
      throw error;
    }

    ports.recordOutcome({
      status: outcome.status,
      switchConfirmed: outcome.switchConfirmed,
      candidate,
    });
    return {
      status: outcome.status,
      switchConfirmed: outcome.switchConfirmed,
      candidate,
    };
  } catch (error) {
    const rollback = ports.rollbackPreparation();
    if (rollback !== undefined) {
      throw new Error(
        `config apply failed; provider files could not be fully restored: ${rollback.message}\n` +
          `original failure: ${messageOf(error)}`,
        { cause: error },
      );
    }
    throw error;
  }
}
