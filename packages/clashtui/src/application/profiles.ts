/**
 * Full-profile source management (design §4/§5, task 4.2).
 *
 * A profile is only registered after its source parses, a complete generation
 * is built and its assets are written. A failed first import leaves no
 * selectable entry. The raw source is stored privately per revision and is
 * never merged with personal settings; the authoritative state holds only a
 * fingerprint, so subscription tokens never reach ordinary output.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';

import { writeAtomicDetailed, type AtomicIo } from '../config/atomic.js';
import {
  assertId,
  newGenerationId,
  newProfileId,
  type RandomBytes,
} from '../config/ids.js';
import {
  PRIVATE_FILE_MODE,
  ensurePrivateDir,
  instancePaths,
  profileAssetsDir,
  profileDir,
  profileSourceRevisionDir,
  resolveWithin,
} from '../config/instance.js';
import {
  expectInteger,
  expectNullableInteger,
  expectNullableString,
  expectObject,
  expectString,
  expectTimestamp,
  type JsonValue,
} from '../config/json.js';
import type { InstanceLockOptions } from '../config/publish-lock.js';
import { isSingBoxDocument, SING_BOX_REFUSAL } from '../config/profile.js';
import {
  MANAGED_SETTING_KEYS,
  readStateV2,
  type ProfileRecordV2,
  type QuotaV2,
  type SourceDescriptor,
  type StateV2,
} from '../config/state-v2.js';
import {
  fetchSubscriptionDetailed,
  type SubscriptionQuota,
} from '../controller/subscription.js';
import type { PublishRuntime, PublicationResult } from './publish.js';
import { publishGeneration } from './publish.js';
import { commitStateChange, type StateCommitResult } from './state-commit.js';
import {
  buildGeneration,
  loadPreparedGeneration,
  sha256Hex,
  type GenerationMixinInput,
  type GenerationPlainInput,
  type GenerationScriptInput,
} from './generation.js';
import { OverrideService } from './overrides.js';

export class ProfileServiceError extends Error {
  readonly code:
    | 'invalid_name'
    | 'invalid_source'
    | 'fetch_failed'
    | 'invalid_config'
    | 'profile_not_found'
    | 'profile_in_use'
    | 'no_saved_generation'
    | 'state_missing';
  constructor(
    code: ProfileServiceError['code'],
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'ProfileServiceError';
    this.code = code;
  }
}

/** Private metadata for one stored source revision. */
export interface SourceRevisionRecord {
  readonly schemaVersion: 1;
  readonly kind: 'url' | 'file';
  /** Full URL/path; private (0600), never logged. */
  readonly location: string;
  readonly fetchedAt: string;
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly statusCode: number | null;
  readonly contentType: string | null;
}

export interface FetchedSource {
  readonly text: string;
  readonly kind: 'url' | 'file';
  readonly location: string;
  readonly fetchedAt: string;
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly statusCode: number | null;
  readonly contentType: string | null;
  readonly quota: SubscriptionQuota | null;
}

export type ProfileSourceInput =
  | { readonly kind: 'url'; readonly url: string }
  | { readonly kind: 'file'; readonly path: string };

export interface ProfileServiceDeps {
  readonly controller: {
    readonly endpoint: string;
    readonly secret: string;
    readonly mixedPort: number;
  };
  readonly fetchUrl?: (url: string) => Promise<FetchedSource>;
  readonly readLocalFile?: (path: string) => Buffer | string;
  readonly now?: () => Date;
  readonly random?: RandomBytes;
  readonly io?: AtomicIo;
  readonly lockOptions?: InstanceLockOptions;
  readonly userConfigPath?: string;
}

export interface ImportedProfile {
  readonly profileId: string;
  readonly generationId: string;
  readonly sourceRevision: number;
  readonly state: StateV2;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function validateProfileName(name: string): string {
  if (typeof name !== 'string' || name.trim() === '') {
    throw new ProfileServiceError('invalid_name', 'profile name must not be empty');
  }
  if (name.length > 128) {
    throw new ProfileServiceError('invalid_name', 'profile name is too long');
  }
  for (const character of name) {
    if (character === '/' || character === '\\') {
      throw new ProfileServiceError(
        'invalid_name',
        'profile name must not contain a path separator',
      );
    }
    if (/[\u0000-\u001f\u007f-\u009f]/.test(character)) {
      throw new ProfileServiceError(
        'invalid_name',
        'profile name must not contain control characters',
      );
    }
  }
  return name;
}

export function quotaToState(quota: SubscriptionQuota | null): QuotaV2 | null {
  if (quota === null) return null;
  return {
    usedBytes: quota.usedBytes,
    totalBytes: quota.totalBytes,
    expiresAt: quota.expiresAt,
  };
}

function defaultFetch(deps: ProfileServiceDeps) {
  return async (url: string): Promise<FetchedSource> => {
    const result = await fetchSubscriptionDetailed({
      url,
      ...(deps.now === undefined ? {} : { now: deps.now }),
    });
    return {
      text: result.body.toString('utf8'),
      kind: 'url',
      location: url,
      fetchedAt: result.metadata.fetchedAt,
      etag: result.metadata.etag,
      lastModified: result.metadata.lastModified,
      statusCode: result.metadata.statusCode,
      contentType: result.metadata.contentType,
      quota: result.metadata.quota,
    };
  };
}

function parseConfigMapping(text: string, label: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = parseYaml(text);
  } catch (error) {
    throw new ProfileServiceError(
      'invalid_config',
      `${label}: invalid YAML: ${messageOf(error)}`,
      { cause: error },
    );
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ProfileServiceError(
      'invalid_config',
      `${label}: expected a YAML mapping at the top level`,
    );
  }
  if (isSingBoxDocument(value)) {
    throw new ProfileServiceError('invalid_config', `${label}: ${SING_BOX_REFUSAL}`);
  }
  return value as Record<string, unknown>;
}

export function writeSourceRevision(
  instanceRoot: string,
  profileId: string,
  revision: number,
  source: FetchedSource,
  io?: AtomicIo,
): void {
  const directory = profileSourceRevisionDir(instanceRoot, profileId, revision);
  ensurePrivateDir(directory);
  const record = {
    schemaVersion: 1,
    kind: source.kind,
    location: source.location,
    fetchedAt: source.fetchedAt,
    etag: source.etag,
    lastModified: source.lastModified,
    statusCode: source.statusCode,
    contentType: source.contentType,
  };
  writeAtomicDetailed(
    resolveWithin(directory, 'source.yaml'),
    source.text,
    { defaultMode: PRIVATE_FILE_MODE, ...(io === undefined ? {} : { io }) },
  );
  writeAtomicDetailed(
    resolveWithin(directory, 'source.json'),
    `${JSON.stringify(record, null, 2)}\n`,
    { defaultMode: PRIVATE_FILE_MODE, ...(io === undefined ? {} : { io }) },
  );
}

export function readSourceRecord(
  instanceRoot: string,
  profileId: string,
  revision: number,
): SourceRevisionRecord {
  const directory = profileSourceRevisionDir(instanceRoot, profileId, revision);
  let text: string;
  try {
    text = readFileSync(resolveWithin(directory, 'source.json'), 'utf8');
  } catch (error) {
    throw new ProfileServiceError(
      'state_missing',
      `source revision ${revision} for ${profileId} is missing: ${messageOf(error)}`,
      { cause: error },
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new ProfileServiceError(
      'state_missing',
      `source revision ${revision} for ${profileId} is corrupt`,
      { cause: error },
    );
  }
  const record = expectObject(value, 'source.json', [
    'schemaVersion',
    'kind',
    'location',
    'fetchedAt',
    'etag',
    'lastModified',
    'statusCode',
    'contentType',
  ]);
  if (record['schemaVersion'] !== 1) {
    throw new ProfileServiceError(
      'state_missing',
      `source revision ${revision} has an unsupported schema version`,
    );
  }
  return {
    schemaVersion: 1,
    kind: record['kind'] === 'file' ? 'file' : 'url',
    location: expectString(record['location'], 'source.location', {
      minLength: 1,
      maxLength: 8192,
    }),
    fetchedAt: expectTimestamp(record['fetchedAt'], 'source.fetchedAt'),
    etag: expectNullableString(record['etag'], 'source.etag', { maxLength: 512 }),
    lastModified: expectNullableString(record['lastModified'], 'source.lastModified', {
      maxLength: 512,
    }),
    statusCode: expectNullableInteger(record['statusCode'], 'source.statusCode', {
      min: 100,
      max: 599,
    }),
    contentType: expectNullableString(record['contentType'], 'source.contentType', {
      maxLength: 256,
    }),
  };
}

export class ProfileService {
  readonly instanceRoot: string;
  private readonly deps: ProfileServiceDeps;

  constructor(instanceRoot: string, deps: ProfileServiceDeps) {
    this.instanceRoot = instanceRoot;
    this.deps = deps;
  }

  private now(): Date {
    return this.deps.now === undefined ? new Date() : this.deps.now();
  }

  private async fetchSource(source: ProfileSourceInput): Promise<FetchedSource> {
    if (source.kind === 'url') {
      const fetcher = this.deps.fetchUrl ?? defaultFetch(this.deps);
      try {
        const fetched = await fetcher(source.url);
        return { ...fetched, kind: 'url', location: source.url };
      } catch (error) {
        if (error instanceof ProfileServiceError) throw error;
        throw new ProfileServiceError(
          'fetch_failed',
          `failed to fetch the subscription: ${messageOf(error)}`,
          { cause: error },
        );
      }
    }
    const reader =
      this.deps.readLocalFile ??
      ((path: string) => readFileSync(path));
    let bytes: Buffer | string;
    try {
      bytes = await reader(source.path);
    } catch (error) {
      throw new ProfileServiceError(
        'fetch_failed',
        `failed to read the local config ${source.path}: ${messageOf(error)}`,
        { cause: error },
      );
    }
    const text = Buffer.isBuffer(bytes) ? bytes.toString('utf8') : bytes;
    return {
      text,
      kind: 'file',
      location: source.path,
      fetchedAt: this.now().toISOString(),
      etag: null,
      lastModified: null,
      statusCode: null,
      contentType: null,
      quota: null,
    };
  }

  private async prepare(
    profileId: string,
    name: string,
    sourceRevision: number,
    fetched: FetchedSource,
    generationId: string,
    binding: {
      readonly plain: GenerationPlainInput | null;
      readonly script: GenerationScriptInput | null;
      readonly mixin: GenerationMixinInput | null;
    } = { plain: null, script: null, mixin: null },
    settings: Readonly<Record<string, JsonValue>> = {},
  ) {
    parseConfigMapping(fetched.text, 'source');
    const generation = await buildGeneration({
      instanceRoot: this.instanceRoot,
      controller: this.deps.controller,
      profileId,
      profileName: name,
      sourceRevision,
      sourceText: fetched.text,
      plain: binding.plain,
      script: binding.script,
      mixin: binding.mixin,
      settings,
      generationId,
      ...(this.deps.random === undefined ? {} : { random: this.deps.random }),
      ...(this.deps.now === undefined ? {} : { now: this.now().toISOString() }),
    });
    writeSourceRevision(
      this.instanceRoot,
      profileId,
      sourceRevision,
      fetched,
      this.deps.io,
    );
    return generation;
  }

  private profileRecord(
    base: {
      profileId: string;
      name: string;
      fetched: FetchedSource;
      sourceRevision: number;
      generationId: string;
      revision: number;
      scheduleEnabled: boolean;
    },
    existing?: ProfileRecordV2,
  ): ProfileRecordV2 {
    const source: SourceDescriptor = {
      kind: base.fetched.kind,
      fingerprint: sha256Hex(base.fetched.location),
    };
    const schedule = {
      enabled: base.scheduleEnabled,
      intervalSeconds: base.scheduleEnabled ? 21_600 : null,
      nextDueAt: base.scheduleEnabled
        ? new Date(
            Date.parse(base.fetched.fetchedAt) + 21_600_000,
          ).toISOString()
        : null,
      lastAttemptAt: existing?.schedule.lastAttemptAt ?? null,
      lastSuccessAt: base.fetched.fetchedAt,
      failureCount: 0,
    };
    return {
      profileId: base.profileId,
      name: base.name,
      source,
      sourceRevision: base.sourceRevision,
      override: existing?.override ?? { kind: 'none', assetId: null },
      settings: existing?.settings ?? {},
      selections: existing?.selections ?? {},
      schedule,
      metadata: {
        quota: quotaToState(base.fetched.quota),
        fetchedAt: base.fetched.fetchedAt,
        etag: base.fetched.etag,
        lastModified: base.fetched.lastModified,
        lastApplyAt: existing?.metadata.lastApplyAt ?? null,
      },
      saved: { generationId: base.generationId, revision: base.revision },
      apply: existing?.apply ?? { kind: 'saved' },
    };
  }

  /** Import a complete URL/local profile; nothing is registered on failure. */
  async importProfile(input: {
    readonly name: string;
    readonly source: ProfileSourceInput;
    readonly expectedRevision: number;
    readonly operationId: string;
    readonly profileId?: string;
    readonly generationId?: string;
  }): Promise<ImportedProfile> {
    const name = validateProfileName(input.name);
    const state = readStateV2(instancePaths(this.instanceRoot).currentStateFile);
    if (state === undefined) {
      throw new ProfileServiceError(
        'state_missing',
        'authoritative state is missing; run an explicit setup first',
      );
    }
    const profileId = input.profileId ?? newProfileId(this.deps.random);
    assertId('profile', profileId, 'profileId');
    const generationId = input.generationId ?? newGenerationId(this.deps.random);
    const fetched = await this.fetchSource(input.source);
    const revision = state.revision + 1;
    const overrides = new OverrideService(this.instanceRoot, {
      ...(this.deps.now === undefined ? {} : { now: this.deps.now }),
      ...(this.deps.userConfigPath === undefined ? {} : { userConfigPath: this.deps.userConfigPath }),
    });
    let generation;
    try {
      generation = await this.prepare(
        profileId,
        name,
        1,
        fetched,
        generationId,
        overrides.bindingInputs(profileId, { kind: 'none', assetId: null }),
      );
    } catch (error) {
      rmSync(generationDirSafe(this.instanceRoot, generationId), {
        recursive: true,
        force: true,
      });
      rmSync(profileDir(this.instanceRoot, profileId), {
        recursive: true,
        force: true,
      });
      throw error;
    }
    const record = this.profileRecord({
      profileId,
      name,
      fetched,
      sourceRevision: 1,
      generationId: generation.generationId,
      revision,
      scheduleEnabled: fetched.kind === 'url',
    });
    let committed: StateCommitResult;
    try {
      committed = await commitStateChange({
        instanceRoot: this.instanceRoot,
        expectedRevision: input.expectedRevision,
        operationId: input.operationId,
        change: (current) => {
          if (current.profiles[profileId] !== undefined) {
            throw new ProfileServiceError(
              'invalid_source',
              `profile ${profileId} already exists`,
            );
          }
          return { profiles: { ...current.profiles, [profileId]: record } };
        },
        now: this.now().toISOString(),
        ...(this.deps.io === undefined ? {} : { io: this.deps.io }),
        ...(this.deps.lockOptions === undefined
          ? {}
          : { lockOptions: this.deps.lockOptions }),
      });
    } catch (error) {
      rmSync(profileDir(this.instanceRoot, profileId), {
        recursive: true,
        force: true,
      });
      rmSync(generationDirSafe(this.instanceRoot, generationId), {
        recursive: true,
        force: true,
      });
      throw error;
    }
    return {
      profileId,
      generationId: generation.generationId,
      sourceRevision: 1,
      state: committed.state,
    };
  }

  async renameProfile(input: {
    readonly profileId: string;
    readonly name: string;
    readonly expectedRevision: number;
    readonly operationId: string;
  }): Promise<StateCommitResult> {
    const name = validateProfileName(input.name);
    return commitStateChange({
      instanceRoot: this.instanceRoot,
      expectedRevision: input.expectedRevision,
      operationId: input.operationId,
      change: (state) => {
        const profile = state.profiles[input.profileId];
        if (profile === undefined) {
          throw new ProfileServiceError(
            'profile_not_found',
            `profile ${input.profileId} is not present`,
          );
        }
        return {
          profiles: {
            ...state.profiles,
            [input.profileId]: { ...profile, name },
          },
        };
      },
      now: this.now().toISOString(),
      ...(this.deps.io === undefined ? {} : { io: this.deps.io }),
      ...(this.deps.lockOptions === undefined
        ? {}
        : { lockOptions: this.deps.lockOptions }),
    });
  }

  async deleteProfile(input: {
    readonly profileId: string;
    readonly expectedRevision: number;
    readonly operationId: string;
  }): Promise<StateCommitResult> {
    return commitStateChange({
      instanceRoot: this.instanceRoot,
      expectedRevision: input.expectedRevision,
      operationId: input.operationId,
      change: (state) => {
        if (state.activeProfileId === input.profileId) {
          throw new ProfileServiceError(
            'profile_in_use',
            'the active profile cannot be deleted; select another profile first',
          );
        }
        if (state.profiles[input.profileId] === undefined) {
          throw new ProfileServiceError(
            'profile_not_found',
            `profile ${input.profileId} is not present`,
          );
        }
        const profiles = { ...state.profiles };
        delete profiles[input.profileId];
        return { profiles };
      },
      now: this.now().toISOString(),
      ...(this.deps.io === undefined ? {} : { io: this.deps.io }),
      ...(this.deps.lockOptions === undefined
        ? {}
        : { lockOptions: this.deps.lockOptions }),
    });
  }

  /** Replace the source (new revision), keeping settings/bindings and apply state. */
  async editSource(input: {
    readonly profileId: string;
    readonly source: ProfileSourceInput;
    readonly expectedRevision: number;
    readonly operationId: string;
  }): Promise<{ readonly sourceRevision: number; readonly generationId: string; readonly state: StateV2 }> {
    const state = readStateV2(instancePaths(this.instanceRoot).currentStateFile);
    if (state === undefined) {
      throw new ProfileServiceError('state_missing', 'authoritative state is missing');
    }
    const profile = state.profiles[input.profileId];
    if (profile === undefined) {
      throw new ProfileServiceError(
        'profile_not_found',
        `profile ${input.profileId} is not present`,
      );
    }
    const fetched = await this.fetchSource(input.source);
    const sourceRevision = profile.sourceRevision + 1;
    const generationId = newGenerationId(this.deps.random);
    const overrides = new OverrideService(this.instanceRoot, {
      ...(this.deps.now === undefined ? {} : { now: this.deps.now }),
      ...(this.deps.userConfigPath === undefined ? {} : { userConfigPath: this.deps.userConfigPath }),
    });
    const binding = overrides.bindingInputs(input.profileId, profile.override);
    let generation;
    try {
      generation = await this.prepare(
        input.profileId,
        profile.name,
        sourceRevision,
        fetched,
        generationId,
        binding,
        profile.settings,
      );
    } catch (error) {
      rmSync(generationDirSafe(this.instanceRoot, generationId), {
        recursive: true,
        force: true,
      });
      throw error;
    }
    const record = this.profileRecord(
      {
        profileId: input.profileId,
        name: profile.name,
        fetched,
        sourceRevision,
        generationId,
        revision: state.revision + 1,
        scheduleEnabled: profile.schedule.enabled,
      },
      profile,
    );
    // The active running config still points at the old generation; `apply`
    // is intentionally preserved so the UI can show saved vs applied.
    const committed = await commitStateChange({
      instanceRoot: this.instanceRoot,
      expectedRevision: input.expectedRevision,
      operationId: input.operationId,
      change: (current) => {
        if (current.profiles[input.profileId] === undefined) {
          throw new ProfileServiceError(
            'profile_not_found',
            `profile ${input.profileId} was removed while the new source was being prepared`,
          );
        }
        return {
          profiles: { ...current.profiles, [input.profileId]: record },
        };
      },
      now: this.now().toISOString(),
      ...(this.deps.io === undefined ? {} : { io: this.deps.io }),
      ...(this.deps.lockOptions === undefined
        ? {}
        : { lockOptions: this.deps.lockOptions }),
    });
    return {
      sourceRevision,
      generationId: generation.generationId,
      state: committed.state,
    };
  }

  /** Switch to an existing complete generation without fetching. */
  async switchToSaved(input: {
    readonly profileId: string;
    readonly expectedRevision: number;
    readonly operationId: string;
    readonly runtime: PublishRuntime;
    readonly mode: 'manual' | 'automatic';
    readonly requiresRestart: boolean;
    readonly allowRestart?: boolean;
    readonly expectedPointer: string | null;
  }): Promise<PublicationResult> {
    const state = readStateV2(instancePaths(this.instanceRoot).currentStateFile);
    if (state === undefined) {
      throw new ProfileServiceError('state_missing', 'authoritative state is missing');
    }
    const profile = state.profiles[input.profileId];
    if (profile === undefined) {
      throw new ProfileServiceError(
        'profile_not_found',
        `profile ${input.profileId} is not present`,
      );
    }
    if (profile.saved === null) {
      throw new ProfileServiceError(
        'no_saved_generation',
        `profile ${input.profileId} has no saved generation to switch to`,
      );
    }
    const generation = loadPreparedGeneration(
      this.instanceRoot,
      profile.saved.generationId,
    );
    return publishGeneration({
      instanceRoot: this.instanceRoot,
      generation,
      operationId: input.operationId,
      expectedRevision: input.expectedRevision,
      expectedPointer: input.expectedPointer,
      mode: input.mode,
      requiresRestart: input.requiresRestart,
      ...(input.allowRestart === undefined ? {} : { allowRestart: input.allowRestart }),
      runtime: input.runtime,
      now: this.now().toISOString(),
      ...(this.deps.lockOptions === undefined
        ? {}
        : { lockOptions: this.deps.lockOptions }),
    });
  }

  /** Read the stored raw source for a profile revision (never settings). */
  readSourceText(profileId: string, revision: number): string {
    const directory = profileSourceRevisionDir(
      this.instanceRoot,
      profileId,
      revision,
    );
    return readFileSync(resolveWithin(directory, 'source.yaml'), 'utf8');
  }

  readSource(profileId: string, revision: number): SourceRevisionRecord {
    return readSourceRecord(this.instanceRoot, profileId, revision);
  }

  /** List content-addressed assets visible to a profile. */
  listAssets(profileId: string): readonly string[] {
    const directory = profileAssetsDir(this.instanceRoot, profileId);
    try {
      return readdirSync(directory).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }
}

function generationDirSafe(instanceRoot: string, generationId: string): string {
  try {
    return resolveWithin(instanceRoot, 'generations', generationId);
  } catch {
    return resolveWithin(instanceRoot, 'generations', 'invalid');
  }
}

/** Fingerprints never expose the URL/path; helpers for adapters/tests. */
export function sourceFingerprint(location: string): string {
  return createHash('sha256').update(location).digest('hex');
}

/** Validate the managed-key restriction for saved settings (shared). */
export function assertNoManagedSettings(
  settings: Readonly<Record<string, unknown>>,
): void {
  for (const key of MANAGED_SETTING_KEYS) {
    if (Object.prototype.hasOwnProperty.call(settings, key)) {
      throw new ProfileServiceError(
        'invalid_config',
        `${JSON.stringify(key)} is instance-managed and cannot be saved in a profile`,
      );
    }
  }
}

/** Bounded JSON for previews/adapters. */
export type ProfileJson = JsonValue;
