/**
 * Script/override use cases (design §5, task 4.4).
 *
 * - `preview` builds and optionally validates a candidate in a private staging
 *   root: it never writes state, a generation, a binding or a service.
 * - `applyBinding` regenerates the candidate first and only then commits the
 *   binding: the active profile publishes through the normal transaction, an
 *   inactive profile is saved without touching the active proxy.
 */

import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { InstanceLockOptions } from '../config/publish-lock.js';
import type { JsonValue } from '../config/json.js';
import {
  newGenerationId,
  type RandomBytes,
} from '../config/ids.js';
import {
  readStateV2,
  serializeStateV2,
  type OverrideBinding,
  type ProfileRecordV2,
  type StateV2,
} from '../config/state-v2.js';
import { instancePaths, profileSourceRevisionDir, resolveWithin } from '../config/instance.js';
import type { AtomicIo } from '../config/atomic.js';
import {
  buildGeneration,
  loadPreparedGeneration,
} from './generation.js';
import {
  OverrideService,
  dropOverrideSlot,
  mergeOverrideBinding,
  type OverrideAssetKind,
  type OverrideSlot,
  type ResolvedScriptInputs,
} from './overrides.js';
import {
  publishGeneration,
  readPointerTarget,
  recordSavedGeneration,
  type PublicationResult,
  type PublishRuntime,
} from './publish.js';
import { candidateRequiresRestart } from './journal.js';
import type { StateCommitResult } from './state-commit.js';

export class ScriptActionError extends Error {
  readonly code:
    | 'profile_not_found'
    | 'state_missing'
    | 'runtime_required'
    | 'binding_invalid'
    | 'asset_not_found'
    | 'source_unreadable';
  constructor(code: ScriptActionError['code'], message: string) {
    super(message);
    this.name = 'ScriptActionError';
    this.code = code;
  }
}

export interface ScriptActionDeps {
  readonly controller: {
    readonly endpoint: string;
    readonly secret: string;
    readonly mixedPort: number;
  };
  readonly overrides: OverrideService;
  readonly now?: () => Date;
  readonly random?: RandomBytes;
  readonly io?: AtomicIo;
  readonly lockOptions?: InstanceLockOptions;
  readonly validate?: (configPath: string) => Promise<void> | void;
}

export interface DraftScript {
  readonly bytes: Uint8Array;
  readonly resources?: readonly { readonly path: string; readonly bytes: Uint8Array }[];
  readonly entryName?: string;
}

export interface PreviewInput {
  readonly profileId: string;
  /** Run the currently bound (or draft) script; default true. */
  readonly runScript?: boolean;
  readonly draft?: DraftScript;
  /** Optional execution timeout for the preview script. */
  readonly scriptTimeoutMs?: number;
  readonly keep?: boolean;
}

export interface PreviewResult {
  readonly profileId: string;
  readonly summary: {
    readonly proxies: number;
    readonly proxyGroups: number;
    readonly rules: number;
    readonly proxyProviders: number;
    readonly ruleProviders: number;
  };
  readonly runsScript: boolean;
  readonly scriptExecuted: boolean;
  readonly validated: boolean;
  readonly fullyValidated: boolean;
  readonly restartRequired: boolean;
  readonly restartReason: string;
  readonly forcedKeys: readonly string[];
  /** Fields whose earlier stage value was replaced by saved settings. */
  readonly settingOverrides: readonly string[];
  /** The followed source file has content the binding does not hold yet. */
  readonly sourceChanged: boolean;
  /** Followed source path, when this profile follows one. */
  readonly sourcePath: string | null;
  readonly note: string;
  readonly stagingDirectory: string;
  cleanup(): void;
}

export interface BindingAction {
  readonly profileId: string;
  readonly binding: OverrideBinding;
  /** Clear one slot while keeping the other override kinds bound. */
  readonly disableSlot?: OverrideSlot;
  readonly expectedRevision: number;
  readonly operationId: string;
  readonly runtime?: PublishRuntime;
  readonly mode?: 'manual' | 'automatic';
  readonly requiresRestart?: boolean;
  readonly allowRestart?: boolean;
  readonly expectedPointer?: string | null;
  readonly scriptTimeoutMs?: number;
}

export interface BindingResult {
  readonly publication: PublicationResult | null;
  readonly saved: StateCommitResult | null;
  readonly generationId: string;
  readonly state: StateV2;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class ScriptActions {
  readonly instanceRoot: string;
  private readonly deps: ScriptActionDeps;

  constructor(instanceRoot: string, deps: ScriptActionDeps) {
    this.instanceRoot = instanceRoot;
    this.deps = deps;
  }

  private state(): StateV2 {
    const state = readStateV2(instancePaths(this.instanceRoot).currentStateFile);
    if (state === undefined) {
      throw new ScriptActionError('state_missing', 'authoritative state is missing');
    }
    return state;
  }

  private profile(state: StateV2, profileId: string): ProfileRecordV2 {
    const profile = state.profiles[profileId];
    if (profile === undefined) {
      throw new ScriptActionError(
        'profile_not_found',
        `profile ${profileId} is not present`,
      );
    }
    return profile;
  }

  private sourceText(profile: ProfileRecordV2): string {
    return readText(
      this.instanceRoot,
      profile.profileId,
      profile.sourceRevision,
    );
  }

  /** Build + optionally validate a candidate without touching business state. */
  async preview(input: PreviewInput): Promise<PreviewResult> {
    const state = this.state();
    const profile = this.profile(state, input.profileId);
    const runScript = input.runScript !== false;
    const staging = mkdtempSync(join(tmpdir(), 'clashtui-preview-'));
    chmodSync(staging, 0o700);
    try {
      mkdirSync(join(staging, 'state'), { recursive: true });
      writeFileSync(
        join(staging, 'state', 'current.json'),
        serializeStateV2({ ...state, revision: 1 }),
        { mode: 0o600 },
      );
      const stagingOverrides = new OverrideService(staging, {
        userConfigPath: join(staging, 'isolated-user-config', 'clashtui.yaml'),
        ...(this.deps.now === undefined ? {} : { now: this.deps.now }),
      });
      const existing = this.deps.overrides.bindingInputs(
        profile.profileId,
        profile.override,
      );
      let bound = existing;
      if (existing.script !== null && existing.script.entryPath !== undefined) {
        // A bound script's entry lives in the *business* instance. The preview
        // builds the generation inside a staging instance, which refuses an
        // entry outside its own assets directory, so re-import the same bytes
        // there instead of pointing at the live file.
        const staged = await stagingOverrides.importAsset({
          profileId: profile.profileId,
          kind: 'script',
          bytes: existing.script.bytes,
        });
        bound = {
          ...existing,
          script: stagingOverrides.bindingInputs(profile.profileId, {
            kind: 'script',
            assetId: staged.assetId,
          }).script,
        };
      }
      // A followed source is previewed from its current bytes, never imported:
      // previewing must not write an asset or move the binding.
      const follow = this.deps.overrides.followStatus(profile.profileId, profile.override);
      let sourceChanged = false;
      let sourcePath: string | null = null;
      let draft = input.draft;
      if (draft === undefined && follow.enabled && follow.path !== null) {
        sourcePath = follow.path;
        if (follow.unreadable) {
          throw new ScriptActionError(
            'source_unreadable',
            `follow source ${follow.path} is not readable`,
          );
        }
        if (follow.drifted) {
          draft = { bytes: readFileSync(follow.path) };
          sourceChanged = true;
        }
      }
      let inputs = bound;
      if (draft !== undefined) {
        const imported = await stagingOverrides.importAsset({
          profileId: profile.profileId,
          kind: 'script',
          bytes: draft.bytes,
          ...(draft.resources === undefined ? {} : { resources: draft.resources }),
          ...(draft.entryName === undefined ? {} : { entryName: draft.entryName }),
        });
        const stagedInputs = stagingOverrides.bindingInputs(profile.profileId, {
          kind: 'script',
          assetId: imported.assetId,
        });
        inputs = { ...existing, script: stagedInputs.script };
      }
      const script = inputs.script;
      const runsScript = script !== null;
      const generation = await buildGeneration({
        instanceRoot: staging,
        controller: this.deps.controller,
        profileId: profile.profileId,
        profileName: profile.name,
        sourceRevision: profile.sourceRevision,
        sourceText: this.sourceText(profile),
        plain: inputs.plain,
        script:
          runScript || script === null
            ? script === null || input.scriptTimeoutMs === undefined
              ? script
              : { ...script, timeoutMs: input.scriptTimeoutMs }
            : null,
        mixin: inputs.mixin,
        settings: profile.settings,
        now: (this.deps.now === undefined ? new Date() : this.deps.now()).toISOString(),
      });
      let validated = false;
      if (this.deps.validate !== undefined) {
        await this.deps.validate(generation.configPath);
        validated = true;
      }
      let restart = { required: false, reason: 'no active generation to compare' };
      if (state.activeGenerationId !== null) {
        try {
          const active = loadPreparedGeneration(
            this.instanceRoot,
            state.activeGenerationId,
          );
          restart = candidateRequiresRestart(active.candidate, generation.candidate);
        } catch {
          restart = { required: true, reason: 'active generation could not be read' };
        }
      }
      const summary = {
        proxies: generation.manifest.counts.proxies,
        proxyGroups: generation.manifest.counts.proxyGroups,
        rules: generation.manifest.counts.rules,
        proxyProviders: generation.manifest.counts.proxyProviders,
        ruleProviders: generation.manifest.counts.ruleProviders,
      };
      const scriptExecuted = runsScript && runScript;
      const note = [
        !runsScript
          ? 'no script is bound'
          : runScript
            ? 'the trusted script was executed in a staging area; it may have external side effects'
            : 'the script was NOT executed; the candidate is not fully generated',
        validated
          ? 'the candidate passed the core configuration check'
          : 'no core configuration check was run, so this candidate is unverified',
      ].join('; ');
      let cleaned = false;
      const cleanup = (): void => {
        if (cleaned || input.keep === true) return;
        cleaned = true;
        rmSync(staging, { recursive: true, force: true });
      };
      return {
        profileId: profile.profileId,
        summary,
        runsScript,
        scriptExecuted,
        validated,
        fullyValidated: validated && (runScript || !runsScript),
        restartRequired: restart.required,
        restartReason: restart.reason,
        forcedKeys: generation.manifest.forcedKeys,
        settingOverrides: generation.manifest.settingOverrides,
        sourceChanged,
        sourcePath,
        note,
        stagingDirectory: staging,
        cleanup,
      };
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      throw error;
    }
  }

  /**
   * Regenerate with a new binding, then commit it.
   *
   * Active profile: the publish transaction carries the binding and the
   * generation; a failure keeps the old binding and running config. Inactive
   * profile: only the saved generation and binding change, with no reload.
   */
  /** Bound the follow asset set after a committed change. */
  private keepFollowAssets(
    profileId: string,
    resolved: ResolvedScriptInputs,
  ): void {
    const keep =
      resolved.binding.scriptAssetId ??
      (resolved.binding.kind === 'script' ? resolved.binding.assetId : null);
    try {
      this.deps.overrides.pruneFollowAssets(profileId, keep);
    } catch {
      // Housekeeping only: never fail an applied change over garbage collection.
    }
  }

  /** Regenerate a profile from its saved source and current override bindings. */
  async applySettings(input: {
    readonly profileId: string;
    readonly settings: Readonly<Record<string, JsonValue>>;
    readonly expectedRevision: number;
    readonly operationId: string;
    readonly runtime?: PublishRuntime;
  }): Promise<BindingResult> {
    const state = this.state();
    const profile = this.profile(state, input.profileId);
    const validate = this.deps.validate ?? input.runtime?.check;
    if (validate === undefined) {
      throw new Error('profile settings cannot be applied without a core candidate validator');
    }
    const resolved = await this.deps.overrides.resolveScriptInput(
      input.profileId,
      profile.override,
    );
    const generationId = newGenerationId(this.deps.random);
    let generation;
    try {
      generation = await buildGeneration({
        instanceRoot: this.instanceRoot,
        controller: this.deps.controller,
        profileId: profile.profileId,
        profileName: profile.name,
        sourceRevision: profile.sourceRevision,
        sourceText: this.sourceText(profile),
        plain: resolved.inputs.plain,
        script: resolved.inputs.script,
        mixin: resolved.inputs.mixin,
        settings: input.settings,
        generationId,
        ...(this.deps.random === undefined ? {} : { random: this.deps.random }),
        ...(this.deps.now === undefined ? {} : { now: this.deps.now().toISOString() }),
      });
      await validate(generation.configPath);
    } catch (error) {
      rmSync(join(this.instanceRoot, 'generations', generationId), {
        recursive: true,
        force: true,
      });
      throw error;
    }

    const mutateSettings = (next: StateV2): StateV2 => {
      const current = next.profiles[input.profileId];
      if (current === undefined) {
        throw new ScriptActionError(
          'profile_not_found',
          `profile ${input.profileId} is not present in the committed state`,
        );
      }
      return {
        ...next,
        profiles: {
          ...next.profiles,
          [input.profileId]: {
            ...current,
            settings: { ...input.settings },
            override: resolved.binding,
          },
        },
      };
    };
    const active = state.activeProfileId === input.profileId;
    let requiresRestart = false;
    if (active && state.activeGenerationId !== null) {
      try {
        const activeGeneration = loadPreparedGeneration(
          this.instanceRoot,
          state.activeGenerationId,
        );
        requiresRestart = candidateRequiresRestart(
          activeGeneration.candidate,
          generation.candidate,
        ).required;
      } catch {
        // An unreadable baseline cannot prove that a reload is safe.
        requiresRestart = true;
      }
    }
    if (active) {
      if (input.runtime === undefined) {
        rmSync(generation.directory, { recursive: true, force: true });
        throw new ScriptActionError(
          'runtime_required',
          'changing active profile settings requires the daemon runtime',
        );
      }
      const publication = await publishGeneration({
        instanceRoot: this.instanceRoot,
        generation,
        operationId: input.operationId,
        expectedRevision: input.expectedRevision,
        expectedPointer: readPointerTarget(this.instanceRoot),
        mode: 'automatic',
        requiresRestart,
        runtime: input.runtime,
        mutateState: mutateSettings,
        ...(this.deps.now === undefined ? {} : { now: this.deps.now().toISOString() }),
        ...(this.deps.lockOptions === undefined ? {} : { lockOptions: this.deps.lockOptions }),
      });
      if (!publication.committed) {
        rmSync(generation.directory, { recursive: true, force: true });
        throw new Error(publication.failure?.message ?? 'the candidate was not applied');
      }
      this.keepFollowAssets(input.profileId, resolved);
      return { publication, saved: null, generationId, state: publication.state };
    }

    const saved = await recordSavedGeneration({
      instanceRoot: this.instanceRoot,
      profileId: input.profileId,
      generationId,
      operationId: input.operationId,
      expectedRevision: input.expectedRevision,
      mutateState: mutateSettings,
      ...(this.deps.now === undefined ? {} : { now: this.deps.now().toISOString() }),
      ...(this.deps.lockOptions === undefined ? {} : { lockOptions: this.deps.lockOptions }),
    });
    this.keepFollowAssets(input.profileId, resolved);
    return { publication: null, saved, generationId, state: saved.state };
  }

  async applyBinding(input: BindingAction): Promise<BindingResult> {
    const state = this.state();
    const profile = this.profile(state, input.profileId);
    if (input.disableSlot === undefined && input.binding.kind !== 'none') {
      try {
        const { record } = this.deps.overrides.readAsset(
          input.profileId,
          input.binding.assetId as string,
        );
        if (record.kind !== input.binding.kind) {
          throw new ScriptActionError(
            'binding_invalid',
            `binding says ${input.binding.kind} but the asset is ${record.kind}`,
          );
        }
      } catch (error) {
        if (error instanceof ScriptActionError) throw error;
        throw new ScriptActionError(
          'asset_not_found',
          messageOf(error),
        );
      }
    }
    const effective =
      input.disableSlot !== undefined
        ? dropOverrideSlot(profile.override, input.disableSlot)
        : input.binding.kind === 'none'
          ? { kind: 'none' as const, assetId: null }
          : mergeOverrideBinding(
              profile.override,
              input.binding.kind,
              input.binding.assetId as string,
            );
    // A followed source that changed is re-imported here and becomes the
    // committed binding only if this apply publishes or saves successfully.
    const resolved = await this.deps.overrides.resolveScriptInput(
      input.profileId,
      effective,
    );
    const inputs = resolved.inputs;
    const generationId = newGenerationId(this.deps.random);
    const generation = await buildGeneration({
      instanceRoot: this.instanceRoot,
      controller: this.deps.controller,
      profileId: profile.profileId,
      profileName: profile.name,
      sourceRevision: profile.sourceRevision,
      sourceText: this.sourceText(profile),
      plain: inputs.plain,
      script:
        inputs.script === null || input.scriptTimeoutMs === undefined
          ? inputs.script
          : { ...inputs.script, timeoutMs: input.scriptTimeoutMs },
      mixin: inputs.mixin,
      settings: profile.settings,
      generationId,
      ...(this.deps.now === undefined
        ? {}
        : { now: this.deps.now().toISOString() }),
    });
    const withBinding = (next: StateV2): StateV2 => {
      const current = next.profiles[input.profileId];
      if (current === undefined) {
        throw new ScriptActionError(
          'profile_not_found',
          `profile ${input.profileId} is not present in the committed state`,
        );
      }
      return {
        ...next,
        profiles: {
          ...next.profiles,
          [input.profileId]: { ...current, override: resolved.binding },
        },
      };
    };
    const active = state.activeProfileId === input.profileId;
    let requiresRestart = input.requiresRestart ?? false;
    if (
      active &&
      input.mode === 'automatic' &&
      input.requiresRestart === undefined &&
      state.activeGenerationId !== null
    ) {
      try {
        const activeGeneration = loadPreparedGeneration(
          this.instanceRoot,
          state.activeGenerationId,
        );
        requiresRestart = candidateRequiresRestart(
          activeGeneration.candidate,
          generation.candidate,
        ).required;
      } catch {
        // An unreadable baseline cannot prove that a core reload is safe.
        requiresRestart = true;
      }
    }
    if (active) {
      if (input.runtime === undefined) {
        throw new ScriptActionError(
          'runtime_required',
          'changing the active profile requires a runtime adapter',
        );
      }
      const publication = await publishGeneration({
        instanceRoot: this.instanceRoot,
        generation,
        operationId: input.operationId,
        expectedRevision: input.expectedRevision,
        expectedPointer: input.expectedPointer ?? null,
        mode: input.mode ?? 'manual',
        requiresRestart,
        ...(input.allowRestart === undefined ? {} : { allowRestart: input.allowRestart }),
        runtime: input.runtime,
        mutateState: withBinding,
        ...(this.deps.now === undefined
          ? {}
          : { now: this.deps.now().toISOString() }),
        ...(this.deps.lockOptions === undefined
          ? {}
          : { lockOptions: this.deps.lockOptions }),
      });
      this.keepFollowAssets(input.profileId, resolved);
      return {
        publication,
        saved: null,
        generationId,
        state: publication.state,
      };
    }
    const saved = await recordSavedGeneration({
      instanceRoot: this.instanceRoot,
      profileId: input.profileId,
      generationId,
      operationId: input.operationId,
      expectedRevision: input.expectedRevision,
      mutateState: withBinding,
      ...(this.deps.now === undefined
        ? {}
        : { now: this.deps.now().toISOString() }),
      ...(this.deps.lockOptions === undefined
        ? {}
        : { lockOptions: this.deps.lockOptions }),
    });
    this.keepFollowAssets(input.profileId, resolved);
    return { publication: null, saved, generationId, state: saved.state };
  }

  async importAndEnable(input: {
    readonly profileId: string;
    readonly kind: OverrideAssetKind;
    readonly bytes: Uint8Array;
    readonly resources?: DraftScript['resources'];
    readonly entryName?: string;
    readonly expectedRevision: number;
    readonly operationId: string;
    readonly runtime?: PublishRuntime;
    readonly mode?: 'manual' | 'automatic';
    readonly requiresRestart?: boolean;
    readonly allowRestart?: boolean;
    readonly expectedPointer?: string | null;
    readonly scriptTimeoutMs?: number;
  }): Promise<BindingResult & { readonly assetId: string }> {
    const imported = await this.deps.overrides.importAsset({
      profileId: input.profileId,
      kind: input.kind,
      bytes: input.bytes,
      ...(input.resources === undefined ? {} : { resources: input.resources }),
      ...(input.entryName === undefined ? {} : { entryName: input.entryName }),
    });
    const result = await this.applyBinding({
      profileId: input.profileId,
      binding: { kind: input.kind, assetId: imported.assetId },
      expectedRevision: input.expectedRevision,
      operationId: input.operationId,
      ...(input.runtime === undefined ? {} : { runtime: input.runtime }),
      ...(input.mode === undefined ? {} : { mode: input.mode }),
      ...(input.requiresRestart === undefined
        ? {}
        : { requiresRestart: input.requiresRestart }),
      ...(input.allowRestart === undefined
        ? {}
        : { allowRestart: input.allowRestart }),
      ...(input.expectedPointer === undefined
        ? {}
        : { expectedPointer: input.expectedPointer }),
      ...(input.scriptTimeoutMs === undefined
        ? {}
        : { scriptTimeoutMs: input.scriptTimeoutMs }),
    });
    return { ...result, assetId: imported.assetId };
  }

  async disableScript(input: Omit<BindingAction, 'binding'>): Promise<BindingResult> {
    return this.applyBinding({
      ...input,
      binding: { kind: 'none', assetId: null },
    });
  }

  async restoreScript(
    input: Omit<BindingAction, 'binding'> & { readonly assetId: string },
  ): Promise<BindingResult> {
    const { record } = this.deps.overrides.readAsset(input.profileId, input.assetId);
    return this.applyBinding({
      ...input,
      binding: { kind: record.kind, assetId: input.assetId },
    });
  }
}

function readText(
  instanceRoot: string,
  profileId: string,
  revision: number,
): string {
  return readFileSync(
    resolveWithin(
      profileSourceRevisionDir(instanceRoot, profileId, revision),
      'source.yaml',
    ),
    'utf8',
  );
}
