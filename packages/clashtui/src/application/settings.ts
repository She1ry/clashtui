/**
 * Sparse personal settings and per-profile node selections (design §6, task 4.5).
 *
 * Settings are stored sparsely: only explicitly saved fields exist, and resetting
 * a field deletes it ("restore follow the profile") instead of writing a default.
 * Both kinds of change commit through the same revision-checked state gate.
 */

import type { AtomicIo } from '../config/atomic.js';
import type { JsonValue } from '../config/json.js';
import { instancePaths } from '../config/instance.js';
import type { InstanceLockOptions } from '../config/publish-lock.js';
import {
  readStateV2,
  type ProfileRecordV2,
  type StateV2,
} from '../config/state-v2.js';
import { assertManagedSettings } from './generation.js';
import { commitStateChange, type StateCommitResult } from './state-commit.js';

const MAX_SELECTIONS = 200;

export class SettingsError extends Error {
  readonly code:
    | 'profile_not_found'
    | 'state_missing'
    | 'invalid_settings'
    | 'managed_key'
    | 'invalid_selection';
  constructor(code: SettingsError['code'], message: string) {
    super(message);
    this.name = 'SettingsError';
    this.code = code;
  }
}

export interface SettingsCommitInput {
  readonly profileId: string;
  readonly expectedRevision: number;
  readonly operationId: string;
  readonly now?: string;
  readonly io?: AtomicIo;
  readonly lockOptions?: InstanceLockOptions;
}

export interface SelectionInput extends SettingsCommitInput {
  readonly group: string;
  readonly node: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

export class SettingsService {
  readonly instanceRoot: string;
  private readonly lockOptions: InstanceLockOptions | undefined;
  private readonly io: AtomicIo | undefined;

  constructor(
    instanceRoot: string,
    options: { readonly lockOptions?: InstanceLockOptions; readonly io?: AtomicIo } = {},
  ) {
    this.instanceRoot = instanceRoot;
    this.lockOptions = options.lockOptions;
    this.io = options.io;
  }

  private state(): StateV2 {
    const state = readStateV2(instancePaths(this.instanceRoot).currentStateFile);
    if (state === undefined) {
      throw new SettingsError('state_missing', 'authoritative state is missing');
    }
    return state;
  }

  private profile(state: StateV2, profileId: string): ProfileRecordV2 {
    const profile = state.profiles[profileId];
    if (profile === undefined) {
      throw new SettingsError(
        'profile_not_found',
        `profile ${profileId} is not present`,
      );
    }
    return profile;
  }

  /** Sparse settings for one profile; missing fields follow the profile. */
  read(profileId: string): Readonly<Record<string, JsonValue>> {
    return structuredClone(this.profile(this.state(), profileId).settings);
  }

  /**
   * Save explicit values. A `null` value deletes that field (restore follow),
   * matching the CLI's "restore follow the profile" action.
   */
  async update(
    input: SettingsCommitInput & { readonly patch: Record<string, JsonValue> },
  ): Promise<StateCommitResult> {
    if (!isPlainObject(input.patch)) {
      throw new SettingsError('invalid_settings', 'settings patch must be a mapping');
    }
    const patch: Record<string, JsonValue> = {};
    for (const [key, value] of Object.entries(input.patch)) {
      if (key.length === 0 || key.length > 128) {
        throw new SettingsError(
          'invalid_settings',
          `invalid setting name ${JSON.stringify(key)}`,
        );
      }
      if (value === null) {
        patch[key] = null;
        continue;
      }
      try {
        // Rejects functions, BigInt, undefined, cycles and other non-JSON data.
        patch[key] = JSON.parse(JSON.stringify(value)) as JsonValue;
      } catch {
        throw new SettingsError(
          'invalid_settings',
          `setting ${JSON.stringify(key)} is not JSON-compatible`,
        );
      }
    }
    this.assertNotManaged(patch);
    return this.commit(input, (profile) => {
      const next: Record<string, JsonValue> = { ...profile.settings };
      for (const [key, value] of Object.entries(patch)) {
        if (value === null) delete next[key];
        else next[key] = value;
      }
      this.assertNotManaged(next);
      return next;
    });
  }

  /** Delete explicit fields so they follow the profile again. */
  async reset(
    input: SettingsCommitInput & { readonly keys: readonly string[] },
  ): Promise<StateCommitResult> {
    if (!Array.isArray(input.keys) || input.keys.length === 0) {
      throw new SettingsError('invalid_settings', 'reset requires at least one field');
    }
    return this.commit(input, (profile) => {
      const next: Record<string, JsonValue> = { ...profile.settings };
      for (const key of input.keys) delete next[key];
      return next;
    });
  }

  /** Persist one explicit group selection for this profile. */
  async selectNode(input: SelectionInput): Promise<StateCommitResult> {
    return this.commitSelection(input, (profile) => {
      if (Object.keys(profile.selections).length >= MAX_SELECTIONS) {
        throw new SettingsError(
          'invalid_selection',
          `at most ${String(MAX_SELECTIONS)} selections are allowed per profile`,
        );
      }
      return { ...profile.selections, [input.group]: input.node };
    });
  }

  /** Remove explicit selections; the group follows the profile again. */
  async clearSelection(
    input: SettingsCommitInput & {
      readonly group?: string;
      readonly clearAll?: boolean;
    },
  ): Promise<StateCommitResult> {
    if (input.clearAll !== true) {
      if (input.group === undefined || input.group.length === 0) {
        throw new SettingsError(
          'invalid_selection',
          'clearing selections requires a group or clearAll',
        );
      }
    }
    return this.commitState(input, (profile) => {
      if (input.clearAll === true) {
        return { ...profile, selections: {} };
      }
      const next = { ...profile.selections };
      delete next[input.group as string];
      return { ...profile, selections: next };
    });
  }

  private async commitSelection(
    input: SelectionInput,
    change: (profile: ProfileRecordV2) => Record<string, string>,
  ): Promise<StateCommitResult> {
    for (const [label, value] of [
      ['group', input.group],
      ['node', input.node],
    ] as const) {
      if (
        typeof value !== 'string' ||
        value.trim().length === 0 ||
        value.length > 256
      ) {
        throw new SettingsError(
          'invalid_selection',
          `${label} must be a non-empty string of at most 256 characters`,
        );
      }
    }
    return this.commitState(input, (profile) => ({
      ...profile,
      selections: change(profile),
    }));
  }

  private async commit(
    input: SettingsCommitInput,
    change: (profile: ProfileRecordV2) => Record<string, JsonValue>,
  ): Promise<StateCommitResult> {
    return this.commitState(input, (profile) => ({
      ...profile,
      settings: change(profile),
    }));
  }

  private async commitState(
    input: SettingsCommitInput,
    change: (profile: ProfileRecordV2) => ProfileRecordV2,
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
            [input.profileId]: change(profile),
          },
        };
      },
      ...(input.now === undefined ? {} : { now: input.now }),
      ...(input.io === undefined && this.io === undefined
        ? {}
        : { io: (input.io ?? this.io) as AtomicIo }),
      ...(input.lockOptions === undefined && this.lockOptions === undefined
        ? {}
        : {
            lockOptions: (input.lockOptions ?? this.lockOptions) as InstanceLockOptions,
          }),
    });
  }

  private assertNotManaged(settings: Record<string, JsonValue>): void {
    try {
      assertManagedSettings(settings, 'personal settings');
    } catch (error) {
      throw new SettingsError(
        'managed_key',
        error instanceof Error ? error.message : String(error),
      );
    }
  }
}
