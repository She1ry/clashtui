/**
 * Production wiring for the deploy transaction: core pre-check, controller
 * reload/health, and the summary-only last-applied record.
 *
 * The controller client is injected so tests can use a fake HTTP server.
 */

import type { ControllerClient } from '../controller/client.js';
import {
  ControllerError,
} from '../controller/client.js';
import type { Callbacks, Fingerprint } from './deploy.js';
import { fingerprintMatches, hasComparableFields } from './deploy.js';
import { validateCandidateFile } from './validate.js';
import type { SnapshotSettings } from './settings.js';
import { writeLastApplied } from './snapshot.js';
import type { ApplyStatus } from './deploy.js';

export interface HealthRetryOptions {
  readonly timeoutMs?: number;
  readonly retryMs?: number;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function duration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms % 1000 === 0) return `${ms / 1000}s`;
  return `${(ms / 1000).toFixed(3).replace(/0+$/, '').replace(/\.$/, '')}s`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function probeOnce(
  client: ControllerClient,
  fingerprint: Fingerprint,
): Promise<{ apiHealthy: boolean; switchConfirmed: boolean }> {
  await client.version();
  const config = await client.fetchConfigs();
  return {
    apiHealthy: true,
    switchConfirmed: fingerprintMatches(fingerprint, config),
  };
}

/** Bounded health polling (`real_health`), 6 s / 400 ms by default. */
export async function healthWithRetry(
  client: ControllerClient,
  fingerprint: Fingerprint,
  options: HealthRetryOptions = {},
): Promise<{ apiHealthy: boolean; switchConfirmed: boolean }> {
  const timeoutMs = options.timeoutMs ?? 6_000;
  const retryMs = options.retryMs ?? 400;
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      return await probeOnce(client, fingerprint);
    } catch (error) {
      last = error;
      if (Date.now() >= deadline) {
        throw new ControllerError(
          `runtime health check failed after ${duration(timeoutMs)}: ${messageOf(error)}`,
          { cause: error },
        );
      }
      await sleep(retryMs);
    }
  }
}

export interface MihomoCallbacksOptions {
  readonly binPath: string;
  readonly configDir: string;
  readonly client: ControllerClient;
  readonly healthTimeoutMs?: number;
  readonly healthRetryMs?: number;
  readonly environment?: Readonly<Record<string, string | undefined>>;
}

/** Production callbacks for a Mihomo deployment. */
export function createMihomoCallbacks(
  options: MihomoCallbacksOptions,
): Callbacks {
  return {
    check: (candidatePath) =>
      validateCandidateFile(candidatePath, {
        binPath: options.binPath,
        configDir: options.configDir,
        ...(options.environment === undefined
          ? {}
          : { environment: options.environment }),
      }),
    reload: async (targetPath) => {
      await options.client.reload(targetPath);
    },
    health: (fingerprint) =>
      healthWithRetry(options.client, fingerprint, {
        ...(options.healthTimeoutMs === undefined
          ? {}
          : { timeoutMs: options.healthTimeoutMs }),
        ...(options.healthRetryMs === undefined
          ? {}
          : { retryMs: options.healthRetryMs }),
      }),
  };
}

export interface CandidateCounts {
  readonly proxies: number;
  readonly proxyGroups: number;
  readonly rules: number;
  readonly proxyProviders: number;
  readonly ruleProviders: number;
}

function isMap(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sequenceCount(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function mappingCount(value: unknown): number {
  return isMap(value) ? Object.keys(value).length : 0;
}

/** Counts used by `last-applied.yaml`; no config values. */
export function countsFromCandidate(candidate: Record<string, unknown>): CandidateCounts {
  return {
    proxies: sequenceCount(candidate['proxies']),
    proxyGroups: sequenceCount(candidate['proxy-groups']),
    rules: sequenceCount(candidate['rules']),
    proxyProviders: mappingCount(candidate['proxy-providers']),
    ruleProviders: mappingCount(candidate['rule-providers']),
  };
}

export interface RecordApplyOutcome {
  readonly configRoot: string;
  readonly settings: SnapshotSettings;
  readonly profile: string;
  readonly status: ApplyStatus;
  readonly switchConfirmed?: boolean;
  readonly candidate?: Record<string, unknown>;
  readonly now?: Date;
}

/**
 * Write the summary-only last-applied record. Best effort: a failure here must
 * never fail an already-successful deploy. Returns the error, if any, so the
 * caller can log it.
 */
export function recordApplyOutcome(outcome: RecordApplyOutcome): Error | undefined {
  try {
    writeLastApplied({
      configRoot: outcome.configRoot,
      settings: outcome.settings,
      profile: outcome.profile,
      status: outcome.status,
      ...(outcome.switchConfirmed === undefined
        ? {}
        : { switchConfirmed: outcome.switchConfirmed }),
      ...(outcome.candidate === undefined
        ? {}
        : { counts: countsFromCandidate(outcome.candidate) }),
      ...(outcome.now === undefined ? {} : { now: outcome.now }),
    });
    return undefined;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

/** True when a fingerprint can independently confirm a controller switch. */
export function canConfirmSwitch(fingerprint: Fingerprint): boolean {
  return hasComparableFields(fingerprint);
}
