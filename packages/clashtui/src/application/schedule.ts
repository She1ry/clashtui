/**
 * Per-profile refresh schedules (design §6, task 5.1).
 *
 * Remote profiles default to every six hours and local files to disabled.
 * Interval changes and disabling are explicit, and due times are persisted so a
 * daemon restart catches up at most once instead of replaying missed runs.
 */

import type { AtomicIo } from '../config/atomic.js';
import { instancePaths } from '../config/instance.js';
import type { InstanceLockOptions } from '../config/publish-lock.js';
import {
  MAX_SCHEDULE_SECONDS,
  MIN_SCHEDULE_SECONDS,
  readStateV2,
  type ProfileRecordV2,
  type ScheduleV2,
  type StateV2,
} from '../config/state-v2.js';
import { commitStateChange, type StateCommitResult } from './state-commit.js';

export const DEFAULT_SCHEDULE_SECONDS = 21_600;
export const MAX_BACKOFF_MS = 60 * 60 * 1000;

export class ScheduleError extends Error {
  readonly code:
    | 'profile_not_found'
    | 'state_missing'
    | 'invalid_interval'
    | 'invalid_clock';
  constructor(code: ScheduleError['code'], message: string) {
    super(message);
    this.name = 'ScheduleError';
    this.code = code;
  }
}

export interface ScheduleDeps {
  readonly now?: () => Date;
  readonly jitter?: () => number;
  readonly io?: AtomicIo;
  readonly lockOptions?: InstanceLockOptions;
}

export interface ScheduleChange {
  readonly profileId: string;
  readonly expectedRevision: number;
  readonly operationId: string;
  readonly now?: string;
}

export interface DueProfile {
  readonly profileId: string;
  readonly dueAt: string;
  readonly intervalSeconds: number;
}

function isTimestamp(value: string): boolean {
  return !Number.isNaN(Date.parse(value));
}

export class ScheduleService {
  readonly instanceRoot: string;
  private readonly deps: ScheduleDeps;

  constructor(instanceRoot: string, deps: ScheduleDeps = {}) {
    this.instanceRoot = instanceRoot;
    this.deps = deps;
  }

  private now(): Date {
    return this.deps.now === undefined ? new Date() : this.deps.now();
  }

  private state(): StateV2 {
    const state = readStateV2(instancePaths(this.instanceRoot).currentStateFile);
    if (state === undefined) {
      throw new ScheduleError('state_missing', 'authoritative state is missing');
    }
    return state;
  }

  private profile(state: StateV2, profileId: string): ProfileRecordV2 {
    const profile = state.profiles[profileId];
    if (profile === undefined) {
      throw new ScheduleError(
        'profile_not_found',
        `profile ${profileId} is not present`,
      );
    }
    return profile;
  }

  read(profileId: string): ScheduleV2 {
    return this.profile(this.state(), profileId).schedule;
  }

  /** Enable with an interval, or disable with `null`. */
  async set(
    input: ScheduleChange & { readonly intervalSeconds: number | null },
  ): Promise<StateCommitResult> {
    const now = input.now ?? this.now().toISOString();
    if (!isTimestamp(now)) {
      throw new ScheduleError('invalid_clock', `invalid time ${JSON.stringify(now)}`);
    }
    if (input.intervalSeconds === null) {
      return this.disable(input);
    }
    const interval = input.intervalSeconds;
    if (
      !Number.isInteger(interval) ||
      interval < MIN_SCHEDULE_SECONDS ||
      interval > MAX_SCHEDULE_SECONDS
    ) {
      throw new ScheduleError(
        'invalid_interval',
        `interval must be an integer between ${String(MIN_SCHEDULE_SECONDS)} and ${String(MAX_SCHEDULE_SECONDS)} seconds`,
      );
    }
    return this.commit(input, now, (profile) => ({
      enabled: true,
      intervalSeconds: interval,
      nextDueAt: new Date(Date.parse(now) + interval * 1000).toISOString(),
      lastAttemptAt: profile.schedule.lastAttemptAt,
      lastSuccessAt: profile.schedule.lastSuccessAt,
      failureCount: 0,
    }));
  }

  async disable(input: ScheduleChange): Promise<StateCommitResult> {
    const now = input.now ?? this.now().toISOString();
    return this.commit(input, now, (profile) => ({
      enabled: false,
      intervalSeconds: null,
      nextDueAt: null,
      lastAttemptAt: profile.schedule.lastAttemptAt,
      lastSuccessAt: profile.schedule.lastSuccessAt,
      failureCount: 0,
    }));
  }

  /** Profiles whose persisted due time has passed, oldest first. */
  due(now: string = this.now().toISOString()): readonly DueProfile[] {
    const at = Date.parse(now);
    if (Number.isNaN(at)) {
      throw new ScheduleError('invalid_clock', `invalid time ${JSON.stringify(now)}`);
    }
    return Object.values(this.state().profiles)
      .filter(
        (profile) =>
          profile.schedule.enabled &&
          profile.schedule.intervalSeconds !== null &&
          profile.schedule.nextDueAt !== null &&
          Date.parse(profile.schedule.nextDueAt) <= at,
      )
      .sort((left, right) => {
        const due =
          Date.parse(left.schedule.nextDueAt as string) -
          Date.parse(right.schedule.nextDueAt as string);
        return due === 0
          ? left.profileId.localeCompare(right.profileId)
          : due;
      })
      .map((profile) => ({
        profileId: profile.profileId,
        dueAt: profile.schedule.nextDueAt as string,
        intervalSeconds: profile.schedule.intervalSeconds as number,
      }));
  }

  async markAttempt(input: ScheduleChange): Promise<StateCommitResult> {
    const now = input.now ?? this.now().toISOString();
    return this.commit(input, now, (profile) => ({
      ...profile.schedule,
      lastAttemptAt: now,
    }));
  }

  /** A successful fetch restarts the interval and clears backoff. */
  async markSuccess(input: ScheduleChange): Promise<StateCommitResult> {
    const now = input.now ?? this.now().toISOString();
    return this.commit(input, now, (profile) => {
      const interval = profile.schedule.intervalSeconds;
      if (interval === null) {
        throw new ScheduleError(
          'invalid_interval',
          'cannot record success for a disabled schedule',
        );
      }
      return {
        ...profile.schedule,
        lastAttemptAt: now,
        lastSuccessAt: now,
        nextDueAt: new Date(Date.parse(now) + interval * 1000).toISOString(),
        failureCount: 0,
      };
    });
  }

  /**
   * A failure keeps the configured interval but schedules a bounded retry:
   * 1, 2, 4 … minutes capped at one hour, with ±10% jitter.
   */
  async markFailure(input: ScheduleChange): Promise<StateCommitResult> {
    const now = input.now ?? this.now().toISOString();
    return this.commit(input, now, (profile) => {
      const interval = profile.schedule.intervalSeconds;
      const failureCount = profile.schedule.failureCount + 1;
      if (interval === null) {
        // A disabled plan records the attempt but never schedules a retry.
        return {
          ...profile.schedule,
          lastAttemptAt: now,
          nextDueAt: null,
          failureCount,
        };
      }
      const delay =
        interval === null
          ? MAX_BACKOFF_MS
          : Math.min(MAX_BACKOFF_MS, 60_000 * 2 ** (failureCount - 1));
      const jitter = this.deps.jitter === undefined ? Math.random() : this.deps.jitter();
      const factor = 0.9 + Math.min(1, Math.max(0, jitter)) * 0.2;
      return {
        ...profile.schedule,
        lastAttemptAt: now,
        nextDueAt: new Date(
          Date.parse(now) + Math.round(delay * factor),
        ).toISOString(),
        failureCount,
      };
    });
  }

  private async commit(
    input: ScheduleChange,
    now: string,
    change: (profile: ProfileRecordV2) => ScheduleV2,
  ): Promise<StateCommitResult> {
    const state = this.state();
    this.profile(state, input.profileId);
    return commitStateChange({
      instanceRoot: this.instanceRoot,
      expectedRevision: input.expectedRevision,
      operationId: input.operationId,
      change: (previous) => {
        const profile = this.profile(previous, input.profileId);
        return {
          profiles: {
            ...previous.profiles,
            [input.profileId]: { ...profile, schedule: change(profile) },
          },
        };
      },
      now,
      ...(this.deps.io === undefined ? {} : { io: this.deps.io }),
      ...(this.deps.lockOptions === undefined
        ? {}
        : { lockOptions: this.deps.lockOptions }),
    });
  }
}
