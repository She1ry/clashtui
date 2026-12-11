/**
 * Shared profile refresh path (design §6, tasks 5.3–5.5).
 *
 * One path serves manual and scheduled refreshes: fetch through the explicit
 * transport, rebuild with the existing override/settings, validate, then either
 * publish (active profile) or save (inactive). Failures keep the working
 * configuration and record a bounded backoff; stale results never overwrite a
 * newer source, plan or state revision.
 */

import { rmSync } from 'node:fs';
import { join } from 'node:path';

import {
  newGenerationId,
  newOperationEpoch,
  newOperationId,
  type RandomBytes,
} from '../config/ids.js';
import { instancePaths } from '../config/instance.js';
import {
  readStateV2,
  type ProfileRecordV2,
  type StateV2,
} from '../config/state-v2.js';
import { profileSourceRevisionDir } from '../config/instance.js';
import type { AtomicIo } from '../config/atomic.js';
import type { InstanceLockOptions } from '../config/publish-lock.js';
import {
  buildGeneration,
  loadPreparedGeneration,
  type BuiltGeneration,
} from './generation.js';
import { OverrideService, type ResolvedScriptInputs } from './overrides.js';
import { candidateRequiresRestart } from './journal.js';
import {
  publishGeneration,
  readPointerTarget,
  recordSavedGeneration,
  type PublicationResult,
  type PublishRuntime,
} from './publish.js';
import {
  quotaToState,
  readSourceRecord,
  writeSourceRevision,
  type FetchedSource,
  type ProfileServiceError,
} from './profiles.js';
import { ScheduleService } from './schedule.js';
import {
  downloadSubscription,
  type DownloadMode,
  type DownloadOutcome,
  type DownloadRequest,
} from './transport.js';

export type RefreshStage =
  | 'precondition'
  | 'stale'
  | 'fetch'
  | 'build'
  | 'validation'
  | 'apply';

export type RefreshOutcome =
  | 'applied'
  | 'saved'
  | 'pending_restart'
  | 'saved_pending_start'
  | 'failed';

export class RefreshError extends Error {
  readonly code:
    | 'state_missing'
    | 'profile_not_found'
    | 'not_refreshable'
    | 'runtime_required';
  constructor(code: RefreshError['code'], message: string) {
    super(message);
    this.name = 'RefreshError';
    this.code = code;
  }
}

export interface RefreshRequest {
  readonly profileId: string;
  readonly operationId: string;
  readonly expectedRevision: number;
  /** Source revision captured when the refresh was queued. */
  readonly expectedSourceRevision?: number;
  /** Due token captured by the scheduler; a changed plan rejects the result. */
  readonly expectedDueAt?: string | null;
  readonly transport?: {
    readonly mode: DownloadMode;
    readonly proxyAddr?: string;
    readonly timeoutMs?: number;
    readonly deadlineMs?: number;
  };
  readonly runtime?: PublishRuntime;
  readonly mode?: 'manual' | 'automatic';
  readonly allowRestart?: boolean;
  readonly expectedPointer?: string | null;
  readonly validate?: (configPath: string) => Promise<void> | void;
}

export interface RefreshResult {
  readonly profileId: string;
  readonly operationId: string;
  readonly outcome: RefreshOutcome;
  readonly stage: RefreshStage | null;
  readonly generationId: string | null;
  readonly sourceRevision: number | null;
  readonly state: StateV2 | null;
  readonly publication: PublicationResult | null;
  readonly failure: { readonly code: string; readonly message: string } | null;
  readonly scheduleUpdated: boolean;
  readonly nextDueAt: string | null;
  readonly lastSuccessAt: string | null;
  readonly joined: boolean;
}

export interface RefreshDeps {
  readonly controller: {
    readonly endpoint: string;
    readonly secret: string;
    readonly mixedPort: number;
  };
  readonly overrides?: OverrideService;
  readonly download?: (
    request: DownloadRequest,
  ) => Promise<DownloadOutcome>;
  readonly now?: () => Date;
  readonly jitter?: () => number;
  readonly random?: RandomBytes;
  readonly io?: AtomicIo;
  readonly lockOptions?: InstanceLockOptions;
  readonly validate?: (configPath: string) => Promise<void> | void;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  // Publish failures arrive as `{code, message}` records; stringifying one used
  // to print "[object Object]" instead of the diagnostic it carries.
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown })['message'];
    if (typeof message === 'string' && message !== '') return message;
    const code = (error as { code?: unknown })['code'];
    if (typeof code === 'string' && code !== '') return code;
  }
  return String(error);
}

function stageOf(error: unknown): RefreshStage {
  const code = (error as { code?: string }).code;
  if (code === 'fetch_failed' || code === 'network' || code === 'timeout') {
    return 'fetch';
  }
  return 'build';
}

export class RefreshService {
  readonly instanceRoot: string;
  private readonly deps: RefreshDeps;
  private readonly overrides: OverrideService;

  constructor(instanceRoot: string, deps: RefreshDeps) {
    this.instanceRoot = instanceRoot;
    this.deps = deps;
    this.overrides =
      deps.overrides ??
      new OverrideService(instanceRoot, {
        ...(deps.now === undefined ? {} : { now: deps.now }),
      });
  }

  private now(): Date {
    return this.deps.now === undefined ? new Date() : this.deps.now();
  }

  private state(): StateV2 {
    const state = readStateV2(instancePaths(this.instanceRoot).currentStateFile);
    if (state === undefined) {
      throw new RefreshError('state_missing', 'authoritative state is missing');
    }
    return state;
  }

  private profile(state: StateV2, profileId: string): ProfileRecordV2 {
    const profile = state.profiles[profileId];
    if (profile === undefined) {
      throw new RefreshError(
        'profile_not_found',
        `profile ${profileId} is not present`,
      );
    }
    return profile;
  }

  async refresh(input: RefreshRequest): Promise<RefreshResult> {
    const state = this.state();
    const profile = this.profile(state, input.profileId);
    if (profile.source.kind !== 'url') {
      throw new RefreshError(
        'not_refreshable',
        `profile ${input.profileId} is not a remote subscription`,
      );
    }
    if (
      input.expectedSourceRevision !== undefined &&
      input.expectedSourceRevision !== profile.sourceRevision
    ) {
      return this.stale(input, state, profile, 'source revision changed');
    }
    if (
      input.expectedDueAt !== undefined &&
      input.expectedDueAt !== profile.schedule.nextDueAt
    ) {
      return this.stale(input, state, profile, 'schedule changed');
    }
    const now = this.now();
    const nowIso = now.toISOString();
    const sourceRevision = profile.sourceRevision + 1;
    const generationId = newGenerationId(this.deps.random);

    let fetched: FetchedSource;
    try {
      const record = readSourceRecord(
        this.instanceRoot,
        input.profileId,
        profile.sourceRevision,
      );
      const transport = input.transport ?? { mode: 'direct' as const };
      const download = this.deps.download ?? downloadSubscription;
      const result = await download({
        url: record.location,
        mode: transport.mode,
        ...(transport.proxyAddr === undefined
          ? {}
          : { proxyAddr: transport.proxyAddr }),
        ...(transport.timeoutMs === undefined
          ? {}
          : { timeoutMs: transport.timeoutMs }),
        ...(transport.deadlineMs === undefined
          ? {}
          : { deadlineMs: transport.deadlineMs }),
      });
      fetched = {
        text: result.body.toString('utf8'),
        kind: 'url',
        location: record.location,
        fetchedAt: result.metadata.fetchedAt,
        etag: result.metadata.etag,
        lastModified: result.metadata.lastModified,
        statusCode: result.metadata.statusCode,
        contentType: result.metadata.contentType,
        quota: result.metadata.quota,
      };
    } catch (error) {
      return this.fail(
        input,
        'fetch',
        error,
        (error as { kind?: string }).kind ?? 'network',
      );
    }

    let generation: BuiltGeneration;
    // Following a source file re-reads it here, before anything is built: an
    // unchanged file reuses the bound asset, a changed one becomes a new managed
    // asset that only becomes the binding once the publish commits.
    let resolved: ResolvedScriptInputs | null = null;
    try {
      resolved = await this.overrides.resolveScriptInput(
        profile.profileId,
        profile.override,
      );
    } catch (error) {
      return this.fail(input, 'build', error, 'build_failed');
    }
    const followed = resolved;
    try {
      generation = await buildGeneration({
        instanceRoot: this.instanceRoot,
        controller: this.deps.controller,
        profileId: profile.profileId,
        profileName: profile.name,
        sourceRevision,
        sourceText: fetched.text,
        plain: followed.inputs.plain,
        script: followed.inputs.script,
        mixin: followed.inputs.mixin,
        settings: profile.settings,
        generationId,
        ...(this.deps.now === undefined ? {} : { now: nowIso }),
      });
    } catch (error) {
      rmSync(join(this.instanceRoot, 'generations', generationId), {
        recursive: true,
        force: true,
      });
      this.discardFollowAsset(profile.profileId, followed);
      return this.fail(input, stageOf(error), error, 'build_failed');
    }

    const validator = input.validate ?? this.deps.validate;
    if (validator !== undefined) {
      try {
        await validator(generation.configPath);
      } catch (error) {
        rmSync(join(this.instanceRoot, 'generations', generationId), {
          recursive: true,
          force: true,
        });
        this.discardFollowAsset(profile.profileId, followed);
        return this.fail(input, 'validation', error, 'validation_failed');
      }
    }

    // Re-check after the slow steps: no newer source, plan or state revision
    // may be overwritten by this result.
    const latest = this.state();
    const current = latest.profiles[input.profileId];
    const staleReason =
      current === undefined
        ? 'profile was deleted'
        : latest.revision !== input.expectedRevision
          ? 'state revision changed'
          : current.sourceRevision !== profile.sourceRevision
            ? 'source revision changed'
            : input.expectedDueAt !== undefined &&
                current.schedule.nextDueAt !== input.expectedDueAt
              ? 'schedule changed'
              : null;
    if (staleReason !== null) {
      this.cleanup(generationId, sourceRevision, input.profileId);
      this.discardFollowAsset(profile.profileId, followed);
      return this.stale(input, latest, current, staleReason);
    }

    writeSourceRevision(
      this.instanceRoot,
      input.profileId,
      sourceRevision,
      fetched,
      this.deps.io,
    );
    const nextDueAt =
      profile.schedule.enabled && profile.schedule.intervalSeconds !== null
        ? new Date(
            now.getTime() + profile.schedule.intervalSeconds * 1000,
          ).toISOString()
        : null;
    const mutateState = (next: StateV2): StateV2 => {
      const record = next.profiles[input.profileId];
      if (record === undefined) {
        throw new RefreshError(
          'profile_not_found',
          `profile ${input.profileId} was removed while refreshing`,
        );
      }
      return {
        ...next,
        profiles: {
          ...next.profiles,
          [input.profileId]: {
            ...record,
            sourceRevision,
            // A followed source that changed becomes the binding in the same
            // commit that makes the generation live.
            override: followed.binding,
            metadata: {
              quota: quotaToState(fetched.quota),
              fetchedAt: fetched.fetchedAt,
              etag: fetched.etag,
              lastModified: fetched.lastModified,
              lastApplyAt: record.metadata.lastApplyAt,
            },
            schedule: {
              ...record.schedule,
              lastAttemptAt: nowIso,
              lastSuccessAt: nowIso,
              nextDueAt,
              failureCount: 0,
            },
          },
        },
      };
    };

    const active = state.activeProfileId === input.profileId;
    try {
      if (active) {
        if (input.runtime === undefined) {
          this.cleanup(generationId, sourceRevision, input.profileId);
          throw new RefreshError(
            'runtime_required',
            'refreshing the active profile requires a runtime adapter',
          );
        }
        const requiresRestart = this.restartRequired(
          state,
          generation,
        );
        const publication = await publishGeneration({
          instanceRoot: this.instanceRoot,
          generation,
          operationId: input.operationId,
          expectedRevision: input.expectedRevision,
          expectedPointer:
            input.expectedPointer ?? readPointerTarget(this.instanceRoot),
          mode: input.mode ?? 'automatic',
          requiresRestart,
          allowRestart: input.allowRestart ?? false,
          runtime: input.runtime,
          mutateState,
          ...(this.deps.now === undefined ? {} : { now: nowIso }),
          ...(this.deps.io === undefined ? {} : { io: this.deps.io }),
          ...(this.deps.lockOptions === undefined
            ? {}
            : { lockOptions: this.deps.lockOptions }),
        });
        if (!publication.committed) {
          this.cleanup(generationId, sourceRevision, input.profileId);
          this.discardFollowAsset(profile.profileId, followed);
          return this.fail(input, 'apply', publication.failure ?? {
            code: publication.outcome,
            message: publication.outcome,
          }, publication.outcome);
        }
        const outcome: RefreshOutcome =
          publication.outcome === 'applied_confirmed' ||
          publication.outcome === 'applied_unconfirmed'
            ? 'applied'
            : publication.outcome === 'pending_restart'
              ? 'pending_restart'
              : 'saved_pending_start';
        this.keepFollowAssets(profile.profileId, followed);
        return this.success(
          input,
          outcome,
          generationId,
          sourceRevision,
          publication.state,
          publication,
        );
      }
      const saved = await recordSavedGeneration({
        instanceRoot: this.instanceRoot,
        profileId: input.profileId,
        generationId,
        operationId: input.operationId,
        expectedRevision: input.expectedRevision,
        mutateState,
        ...(this.deps.now === undefined ? {} : { now: nowIso }),
        ...(this.deps.io === undefined ? {} : { io: this.deps.io }),
        ...(this.deps.lockOptions === undefined
          ? {}
          : { lockOptions: this.deps.lockOptions }),
      });
      this.keepFollowAssets(profile.profileId, followed);
      return this.success(
        input,
        'saved',
        generationId,
        sourceRevision,
        saved.state,
        null,
      );
    } catch (error) {
      this.cleanup(generationId, sourceRevision, input.profileId);
      this.discardFollowAsset(profile.profileId, followed);
      const code = (error as { code?: string }).code;
      const stage: RefreshStage =
        code === 'revision_conflict' ||
        code === 'live_pointer_changed' ||
        code === 'stale_source'
          ? 'stale'
          : 'apply';
      return this.fail(input, stage, error, code ?? 'apply_failed');
    }
  }

  /**
   * Drop the asset this run imported for a followed source. Only an asset that
   * no committed state references is removed, so a failed refresh cannot take
   * the live binding's asset with it.
   */
  private discardFollowAsset(
    profileId: string,
    resolved: ResolvedScriptInputs,
  ): void {
    if (resolved.importedAssetId === null) return;
    try {
      this.overrides.removeAssetIfUnreferenced(profileId, resolved.importedAssetId);
    } catch {
      // Best effort: a leftover asset is garbage, not a wrong answer.
    }
  }

  /** Keep the follow asset set bounded once a run has committed. */
  private keepFollowAssets(
    profileId: string,
    resolved: ResolvedScriptInputs,
  ): void {
    const keep =
      resolved.binding.scriptAssetId ??
      (resolved.binding.kind === 'script' ? resolved.binding.assetId : null);
    try {
      this.overrides.pruneFollowAssets(profileId, keep);
    } catch {
      // Pruning is housekeeping; never turn it into a failed refresh.
    }
  }

  /**
   * Remove a prepared but uncommitted generation/source revision. A revision
   * already referenced by the committed state (another writer won the race with
   * the same number) is never deleted.
   */
  private cleanup(
    generationId: string,
    sourceRevision: number,
    profileId: string,
  ): void {
    let state: StateV2 | null = null;
    try {
      state = this.state();
    } catch {
      state = null;
    }
    const profile = state?.profiles[profileId];
    const referenced =
      state !== null &&
      (state.activeGenerationId === generationId ||
        profile?.saved?.generationId === generationId);
    if (!referenced) {
      rmSync(join(this.instanceRoot, 'generations', generationId), {
        recursive: true,
        force: true,
      });
    }
    if (profile === undefined || profile.sourceRevision < sourceRevision) {
      rmSync(
        profileSourceRevisionDir(this.instanceRoot, profileId, sourceRevision),
        { recursive: true, force: true },
      );
    }
  }

  private restartRequired(
    state: StateV2,
    generation: BuiltGeneration,
  ): boolean {
    if (state.activeGenerationId === null) return false;
    try {
      const active = loadPreparedGeneration(
        this.instanceRoot,
        state.activeGenerationId,
      );
      return candidateRequiresRestart(active.candidate, generation.candidate)
        .required;
    } catch {
      return true;
    }
  }

  private async fail(
    input: RefreshRequest,
    stage: RefreshStage,
    error: unknown,
    code: string,
  ): Promise<RefreshResult> {
    const message = messageOf(error);
    const recorded = await this.recordFailure(input.profileId, input.operationId);
    return {
      profileId: input.profileId,
      operationId: input.operationId,
      outcome: 'failed',
      stage,
      generationId: null,
      sourceRevision: null,
      state: recorded.state,
      publication: null,
      failure: { code, message },
      scheduleUpdated: recorded.updated,
      nextDueAt: recorded.nextDueAt,
      lastSuccessAt: recorded.lastSuccessAt,
      joined: false,
    };
  }

  private async stale(
    input: RefreshRequest,
    state: StateV2,
    profile: ProfileRecordV2 | undefined,
    reason: string,
  ): Promise<RefreshResult> {
    return {
      profileId: input.profileId,
      operationId: input.operationId,
      outcome: 'failed',
      stage: 'stale',
      generationId: null,
      sourceRevision: null,
      state,
      publication: null,
      failure: { code: 'stale_result', message: reason },
      scheduleUpdated: false,
      nextDueAt: profile?.schedule.nextDueAt ?? null,
      lastSuccessAt: profile?.schedule.lastSuccessAt ?? null,
      joined: false,
    };
  }

  private async recordFailure(
    profileId: string,
    operationId: string,
  ): Promise<{
    readonly updated: boolean;
    readonly state: StateV2 | null;
    readonly nextDueAt: string | null;
    readonly lastSuccessAt: string | null;
  }> {
    const nowIso = this.now().toISOString();
    try {
      const state = this.state();
      const profile = state.profiles[profileId];
      if (profile === undefined) {
        return {
          updated: false,
          state,
          nextDueAt: null,
          lastSuccessAt: null,
        };
      }
      const schedules = new ScheduleService(this.instanceRoot, {
        now: () => new Date(nowIso),
        ...(this.deps.jitter === undefined ? {} : { jitter: this.deps.jitter }),
        ...(this.deps.io === undefined ? {} : { io: this.deps.io }),
        ...(this.deps.lockOptions === undefined
          ? {}
          : { lockOptions: this.deps.lockOptions }),
      });
      const committed = await schedules.markFailure({
        profileId,
        expectedRevision: state.revision,
        operationId,
        now: nowIso,
      });
      const schedule = committed.state.profiles[profileId]?.schedule;
      return {
        updated: true,
        state: committed.state,
        nextDueAt: schedule?.nextDueAt ?? null,
        lastSuccessAt: schedule?.lastSuccessAt ?? null,
      };
    } catch {
      const state = (() => {
        try {
          return this.state();
        } catch {
          return null;
        }
      })();
      const profile = state?.profiles[profileId];
      return {
        updated: false,
        state,
        nextDueAt: profile?.schedule.nextDueAt ?? null,
        lastSuccessAt: profile?.schedule.lastSuccessAt ?? null,
      };
    }
  }

  private success(
    input: RefreshRequest,
    outcome: RefreshOutcome,
    generationId: string,
    sourceRevision: number,
    state: StateV2,
    publication: PublicationResult | null,
  ): RefreshResult {
    const schedule = state.profiles[input.profileId]?.schedule;
    return {
      profileId: input.profileId,
      operationId: input.operationId,
      outcome,
      stage: null,
      generationId,
      sourceRevision,
      state,
      publication,
      failure: null,
      scheduleUpdated: true,
      nextDueAt: schedule?.nextDueAt ?? null,
      lastSuccessAt: schedule?.lastSuccessAt ?? null,
      joined: false,
    };
  }
}

/** Same-profile refreshes join the in-flight run instead of racing it. */
export class RefreshCoordinator {
  private readonly service: RefreshService;
  private readonly inFlight = new Map<string, Promise<RefreshResult>>();

  constructor(service: RefreshService) {
    this.service = service;
  }

  get pending(): number {
    return this.inFlight.size;
  }

  refresh(input: RefreshRequest): Promise<RefreshResult> {
    const existing = this.inFlight.get(input.profileId);
    if (existing !== undefined) {
      return existing.then((result) => ({ ...result, joined: true }));
    }
    const promise = this.service
      .refresh(input)
      .finally(() => {
        this.inFlight.delete(input.profileId);
      });
    this.inFlight.set(input.profileId, promise);
    return promise;
  }
}

/**
 * Automatic refresh driver. `tick` is explicit so tests use a controlled clock;
 * `start` runs a single catch-up pass and then ticks on a timer without keeping
 * the process alive.
 */
export class RefreshScheduler {
  private readonly coordinator: RefreshCoordinator;
  private readonly instanceRoot: string;
  private readonly deps: {
    readonly now?: () => Date;
    readonly runtime?: PublishRuntime;
    readonly transport?: RefreshRequest['transport'];
    readonly tickMs?: number;
    readonly validate?: (configPath: string) => Promise<void> | void;
    readonly operationId?: () => string;
  };
  private readonly epoch = newOperationEpoch();
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    instanceRoot: string,
    coordinator: RefreshCoordinator,
    deps: {
      readonly now?: () => Date;
      readonly runtime?: PublishRuntime;
      readonly transport?: RefreshRequest['transport'];
      readonly tickMs?: number;
      readonly validate?: (configPath: string) => Promise<void> | void;
      readonly operationId?: () => string;
    } = {},
  ) {
    this.instanceRoot = instanceRoot;
    this.coordinator = coordinator;
    this.deps = deps;
  }

  private now(): Date {
    return this.deps.now === undefined ? new Date() : this.deps.now();
  }

  /** Run every due profile once; stale/deleted/disabled plans are skipped. */
  async tick(): Promise<readonly RefreshResult[]> {
    if (this.running) return [];
    this.running = true;
    try {
      const nowIso = this.now().toISOString();
      const schedules = new ScheduleService(this.instanceRoot, {
        now: () => new Date(nowIso),
      });
      const due = schedules.due(nowIso);
      const results: RefreshResult[] = [];
      for (const item of due) {
        const state = readStateV2(
          instancePaths(this.instanceRoot).currentStateFile,
        );
        const profile = state?.profiles[item.profileId];
        if (state === undefined || profile === undefined) continue;
        const operationId =
          this.deps.operationId === undefined
            ? newOperationId(this.epoch)
            : this.deps.operationId();
        try {
          results.push(
            await this.coordinator.refresh({
              profileId: item.profileId,
              operationId,
              expectedRevision: state.revision,
              expectedSourceRevision: profile.sourceRevision,
              expectedDueAt: item.dueAt,
              mode: 'automatic',
              allowRestart: false,
              ...(this.deps.runtime === undefined
                ? {}
                : { runtime: this.deps.runtime }),
              ...(this.deps.transport === undefined
                ? {}
                : { transport: this.deps.transport }),
              ...(this.deps.validate === undefined
                ? {}
                : { validate: this.deps.validate }),
            }),
          );
        } catch {
          // A profile removed between listing and execution is simply skipped.
        }
      }
      return results;
    } finally {
      this.running = false;
    }
  }

  start(): void {
    if (this.timer !== null) return;
    void this.tick();
    this.timer = setInterval(() => {
      void this.tick();
    }, this.deps.tickMs ?? 60_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }
}
