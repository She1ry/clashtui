/**
 * Authoritative instance state (v2): `state/current.json`.
 *
 * This file is the single source of truth for the selected profile, the active
 * generation, per-profile apply state and the last committed operation. It is
 * replaced atomically as the commit point of a publish; there is no second
 * file with a competing copy of these fields.
 *
 * Parsing is strict: unknown schema versions, unknown keys, malformed values,
 * invalid stable IDs and escaping path components are rejected. Missing files
 * read as `undefined` and are never created here.
 */

import { readFileSync } from 'node:fs';

import {
  assertRevision,
  isGenerationId,
  isOperationId,
  isProfileId,
  nextRevision,
  type Revision,
} from './ids.js';
import {
  JsonShapeError,
  expectArray,
  expectBoolean,
  expectInteger,
  expectJsonValue,
  expectLiteral,
  expectNullableInteger,
  expectNullableString,
  expectNullableTimestamp,
  expectObject,
  expectString,
  expectTimestamp,
  parseJsonObject,
  type JsonValue,
} from './json.js';

/** Version of `state/current.json` understood by this build. */
export const STATE_SCHEMA_VERSION = 2;

/** Schedule bounds from design §7: five minutes … seven days. */
export const MIN_SCHEDULE_SECONDS = 300;
export const MAX_SCHEDULE_SECONDS = 604_800;

/** Bounds for one profile's sparse personal settings. */
export const MAX_SETTINGS_BYTES = 64 * 1024;
export const MAX_SELECTIONS = 512;

/** State/parse failure. */
export class StateV2Error extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'StateV2Error';
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Instance-managed keys a profile's saved settings may not carry.
 *
 * The controller endpoint, its secret and authentication are forced onto every
 * generation (design §5); a profile setting must not be able to move them.
 */
export const MANAGED_SETTING_KEYS: readonly string[] = [
  'external-controller',
  'secret',
  'authentication',
];

/** Six persisted apply states; failures keep the previous state plus a record. */
export type ApplyState =
  | { readonly kind: 'saved' }
  | {
      readonly kind: 'applied';
      readonly generationId: string;
      readonly appliedAt: string;
    }
  | {
      readonly kind: 'saved_pending_start';
      readonly generationId: string;
      readonly savedAt: string;
    }
  | {
      readonly kind: 'pending_restart';
      readonly generationId: string;
      readonly savedAt: string;
    }
  | {
      readonly kind: 'unconfirmed';
      readonly generationId: string;
      readonly appliedAt: string;
      readonly matchedFields: readonly string[];
    }
  | {
      readonly kind: 'recovery_required';
      readonly generationId: string | null;
      readonly reason: string;
    };

export const APPLY_STATE_KINDS: readonly ApplyState['kind'][] = [
  'saved',
  'applied',
  'saved_pending_start',
  'pending_restart',
  'unconfirmed',
  'recovery_required',
];

/** Source descriptor stored in state; the URL/path itself lives privately. */
export interface SourceDescriptor {
  readonly kind: 'url' | 'file';
  /** SHA-256 of the source identity, safe to show in ordinary output. */
  readonly fingerprint: string;
}

/**
 * Per-profile override binding.
 *
 * `kind`/`assetId` are the primary binding for backward compatibility. The
 * optional per-kind fields let a script and a mixin coexist (and a plain
 * override before them); generation always applies plain, then script, then
 * mixin.
 */
export interface OverrideBinding {
  readonly kind: 'none' | 'plain' | 'script' | 'mixin';
  /** Content digest of the primary managed asset; `null` for `none`. */
  readonly assetId: string | null;
  readonly plainAssetId?: string | null;
  readonly scriptAssetId?: string | null;
  readonly mixinAssetId?: string | null;
}

/** Refresh schedule; persisted due time survives restarts. */
export interface ScheduleV2 {
  readonly enabled: boolean;
  readonly intervalSeconds: number | null;
  readonly nextDueAt: string | null;
  readonly lastAttemptAt: string | null;
  readonly lastSuccessAt: string | null;
  /** Consecutive failed refreshes; drives bounded retry backoff. */
  readonly failureCount: number;
}

/** Quota metadata; `null` means unknown, never zero. */
export interface QuotaV2 {
  readonly usedBytes: number | null;
  readonly totalBytes: number | null;
  readonly expiresAt: string | null;
}

export interface ProfileMetadataV2 {
  readonly quota: QuotaV2 | null;
  readonly fetchedAt: string | null;
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly lastApplyAt: string | null;
}

export interface GenerationRefV2 {
  readonly generationId: string;
  readonly revision: Revision;
}

export interface ProfileRecordV2 {
  readonly profileId: string;
  readonly name: string;
  readonly source: SourceDescriptor;
  readonly sourceRevision: Revision;
  readonly override: OverrideBinding;
  readonly settings: Readonly<Record<string, JsonValue>>;
  readonly selections: Readonly<Record<string, string>>;
  readonly schedule: ScheduleV2;
  readonly metadata: ProfileMetadataV2;
  /** Last fully written generation saved for this profile, if any. */
  readonly saved: GenerationRefV2 | null;
  readonly apply: ApplyState;
}

/** `state/current.json`. */
export interface StateV2 {
  readonly schemaVersion: 2;
  readonly revision: Revision;
  readonly activeProfileId: string | null;
  readonly activeGenerationId: string | null;
  readonly lastCommittedOperationId: string | null;
  readonly updatedAt: string;
  readonly profiles: Readonly<Record<string, ProfileRecordV2>>;
}

function expectProfileId(value: unknown, where: string): string {
  if (typeof value !== 'string' || !isProfileId(value)) {
    throw new JsonShapeError(
      `${where}: expected a profile ID (prof_<24 hex>), got ${JSON.stringify(value)}`,
    );
  }
  return value;
}

function expectGenerationId(value: unknown, where: string): string {
  if (typeof value !== 'string' || !isGenerationId(value)) {
    throw new JsonShapeError(
      `${where}: expected a generation ID (gen_<24 hex>), got ${JSON.stringify(value)}`,
    );
  }
  return value;
}

function expectProfileName(value: unknown, where: string): string {
  const name = expectString(value, where, { minLength: 1, maxLength: 128 });
  if (name.trim() === '') {
    throw new JsonShapeError(`${where}: name must not be blank`);
  }
  for (const character of name) {
    if (character === '/' || character === '\\') {
      throw new JsonShapeError(`${where}: name must not contain a path separator`);
    }
    if (/[\u0000-\u001f\u007f-\u009f]/.test(character)) {
      throw new JsonShapeError(`${where}: name must not contain control characters`);
    }
  }
  return name;
}

function expectDigest(value: unknown, where: string): string {
  return expectString(value, where, {
    pattern: /^[0-9a-f]{64}$/,
    patternHint: 'a lowercase SHA-256 content digest',
  });
}

function parseSource(value: unknown, where: string): SourceDescriptor {
  const record = expectObject(value, where, ['kind', 'fingerprint']);
  return {
    kind: expectLiteral(record['kind'], `${where}.kind`, ['url', 'file']),
    fingerprint: expectDigest(record['fingerprint'], `${where}.fingerprint`),
  };
}

function parseOverride(value: unknown, where: string): OverrideBinding {
  const record = expectObject(value, where, [
    'kind',
    'assetId',
    'plainAssetId',
    'scriptAssetId',
    'mixinAssetId',
  ]);
  const kind = expectLiteral(record['kind'], `${where}.kind`, [
    'none',
    'plain',
    'script',
    'mixin',
  ]);
  const assetId =
    record['assetId'] === null
      ? null
      : expectDigest(record['assetId'], `${where}.assetId`);
  if (kind === 'none' && assetId !== null) {
    throw new JsonShapeError(
      `${where}: kind "none" must not reference an asset`,
    );
  }
  if (kind !== 'none' && assetId === null) {
    throw new JsonShapeError(
      `${where}: kind ${JSON.stringify(kind)} requires a managed asset digest`,
    );
  }
  const slot = (key: string): string | null | undefined => {
    const raw = record[key];
    if (raw === undefined) return undefined;
    if (raw === null) return null;
    return expectDigest(raw, `${where}.${key}`);
  };
  const plainAssetId = slot('plainAssetId');
  const scriptAssetId = slot('scriptAssetId');
  const mixinAssetId = slot('mixinAssetId');
  return {
    kind,
    assetId,
    ...(plainAssetId === undefined ? {} : { plainAssetId }),
    ...(scriptAssetId === undefined ? {} : { scriptAssetId }),
    ...(mixinAssetId === undefined ? {} : { mixinAssetId }),
  };
}

function parseSettings(
  value: unknown,
  where: string,
): Readonly<Record<string, JsonValue>> {
  const parsed = expectJsonValue(value, where, {
    maxDepth: 8,
    maxBytes: MAX_SETTINGS_BYTES,
  });
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new JsonShapeError(`${where}: expected an object`);
  }
  const keys = Object.keys(parsed);
  for (const key of keys) {
    if (MANAGED_SETTING_KEYS.includes(key)) {
      throw new JsonShapeError(
        `${where}.${key}: instance-managed keys cannot be saved as profile settings`,
      );
    }
  }
  return parsed as Readonly<Record<string, JsonValue>>;
}

function parseSelections(
  value: unknown,
  where: string,
): Readonly<Record<string, string>> {
  const record = expectObject(value, where);
  const keys = Object.keys(record);
  if (keys.length > MAX_SELECTIONS) {
    throw new JsonShapeError(
      `${where}: at most ${String(MAX_SELECTIONS)} selections are allowed`,
    );
  }
  const result: Record<string, string> = {};
  for (const key of keys) {
    if (key.length === 0 || key.length > 256) {
      throw new JsonShapeError(`${where}: selection keys must be 1..256 characters`);
    }
    result[key] = expectString(record[key], `${where}.${key}`, {
      minLength: 1,
      maxLength: 256,
    });
  }
  return result;
}

function parseSchedule(value: unknown, where: string): ScheduleV2 {
  const record = expectObject(value, where, [
    'enabled',
    'intervalSeconds',
    'nextDueAt',
    'lastAttemptAt',
    'lastSuccessAt',
    'failureCount',
  ]);
  const enabled = expectBoolean(record['enabled'], `${where}.enabled`);
  const intervalSeconds = expectNullableInteger(
    record['intervalSeconds'],
    `${where}.intervalSeconds`,
    { min: MIN_SCHEDULE_SECONDS, max: MAX_SCHEDULE_SECONDS },
  );
  const nextDueAt = expectNullableTimestamp(record['nextDueAt'], `${where}.nextDueAt`);
  if (enabled && intervalSeconds === null) {
    throw new JsonShapeError(
      `${where}: an enabled schedule requires intervalSeconds`,
    );
  }
  if (!enabled && nextDueAt !== null) {
    throw new JsonShapeError(
      `${where}: a disabled schedule must not carry a due time`,
    );
  }
  return {
    enabled,
    intervalSeconds,
    nextDueAt,
    lastAttemptAt: expectNullableTimestamp(
      record['lastAttemptAt'],
      `${where}.lastAttemptAt`,
    ),
    lastSuccessAt: expectNullableTimestamp(
      record['lastSuccessAt'],
      `${where}.lastSuccessAt`,
    ),
    failureCount:
      record['failureCount'] === undefined
        ? 0
        : expectInteger(record['failureCount'], `${where}.failureCount`, {
            min: 0,
            max: 1_000_000,
          }),
  };
}

function parseQuota(value: unknown, where: string): QuotaV2 | null {
  if (value === null) return null;
  const record = expectObject(value, where, ['usedBytes', 'totalBytes', 'expiresAt']);
  return {
    usedBytes: expectNullableInteger(record['usedBytes'], `${where}.usedBytes`, {
      min: 0,
    }),
    totalBytes: expectNullableInteger(record['totalBytes'], `${where}.totalBytes`, {
      min: 0,
    }),
    expiresAt: expectNullableTimestamp(record['expiresAt'], `${where}.expiresAt`),
  };
}

function parseMetadata(value: unknown, where: string): ProfileMetadataV2 {
  const record = expectObject(value, where, [
    'quota',
    'fetchedAt',
    'etag',
    'lastModified',
    'lastApplyAt',
  ]);
  return {
    quota: parseQuota(record['quota'], `${where}.quota`),
    fetchedAt: expectNullableTimestamp(record['fetchedAt'], `${where}.fetchedAt`),
    etag: expectNullableString(record['etag'], `${where}.etag`, { maxLength: 512 }),
    lastModified: expectNullableString(record['lastModified'], `${where}.lastModified`, {
      maxLength: 512,
    }),
    lastApplyAt: expectNullableTimestamp(
      record['lastApplyAt'],
      `${where}.lastApplyAt`,
    ),
  };
}

function parseGenerationRef(value: unknown, where: string): GenerationRefV2 | null {
  if (value === null) return null;
  const record = expectObject(value, where, ['generationId', 'revision']);
  return {
    generationId: expectGenerationId(record['generationId'], `${where}.generationId`),
    revision: expectInteger(record['revision'], `${where}.revision`, { min: 0 }),
  };
}

function rejectForeignFields(
  record: Record<string, unknown>,
  where: string,
  allowed: readonly string[],
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      throw new JsonShapeError(
        `${where}.${key}: field is not valid for this apply state`,
      );
    }
  }
}

function parseApplyState(value: unknown, where: string): ApplyState {
  const record = expectObject(value, where, [
    'kind',
    'generationId',
    'appliedAt',
    'savedAt',
    'matchedFields',
    'reason',
  ]);
  const kind = expectLiteral(record['kind'], `${where}.kind`, APPLY_STATE_KINDS);
  switch (kind) {
    case 'saved':
      rejectForeignFields(record, where, ['kind']);
      return { kind };
    case 'applied':
      rejectForeignFields(record, where, ['kind', 'generationId', 'appliedAt']);
      return {
        kind,
        generationId: expectGenerationId(
          record['generationId'],
          `${where}.generationId`,
        ),
        appliedAt: expectTimestamp(record['appliedAt'], `${where}.appliedAt`),
      };
    case 'saved_pending_start':
      rejectForeignFields(record, where, ['kind', 'generationId', 'savedAt']);
      return {
        kind,
        generationId: expectGenerationId(
          record['generationId'],
          `${where}.generationId`,
        ),
        savedAt: expectTimestamp(record['savedAt'], `${where}.savedAt`),
      };
    case 'pending_restart':
      rejectForeignFields(record, where, ['kind', 'generationId', 'savedAt']);
      return {
        kind,
        generationId: expectGenerationId(
          record['generationId'],
          `${where}.generationId`,
        ),
        savedAt: expectTimestamp(record['savedAt'], `${where}.savedAt`),
      };
    case 'unconfirmed': {
      rejectForeignFields(record, where, [
        'kind',
        'generationId',
        'appliedAt',
        'matchedFields',
      ]);
      const matchedFields = expectArray(
        record['matchedFields'],
        `${where}.matchedFields`,
      );
      if (matchedFields.length > 64) {
        throw new JsonShapeError(`${where}.matchedFields: at most 64 entries`);
      }
      return {
        kind,
        generationId: expectGenerationId(
          record['generationId'],
          `${where}.generationId`,
        ),
        appliedAt: expectTimestamp(record['appliedAt'], `${where}.appliedAt`),
        matchedFields: matchedFields.map((field, index) =>
          expectString(field, `${where}.matchedFields[${String(index)}]`, {
            maxLength: 256,
          }),
        ),
      };
    }
    case 'recovery_required':
      rejectForeignFields(record, where, ['kind', 'generationId', 'reason']);
      return {
        kind,
        generationId:
          record['generationId'] === null
            ? null
            : expectGenerationId(
                record['generationId'],
                `${where}.generationId`,
              ),
        reason: expectString(record['reason'], `${where}.reason`, {
          minLength: 1,
          maxLength: 2048,
        }),
      };
  }
}

function parseProfileRecord(value: unknown, where: string): ProfileRecordV2 {
  const record = expectObject(value, where, [
    'profileId',
    'name',
    'source',
    'sourceRevision',
    'override',
    'settings',
    'selections',
    'schedule',
    'metadata',
    'saved',
    'apply',
  ]);
  return {
    profileId: expectProfileId(record['profileId'], `${where}.profileId`),
    name: expectProfileName(record['name'], `${where}.name`),
    source: parseSource(record['source'], `${where}.source`),
    sourceRevision: expectInteger(record['sourceRevision'], `${where}.sourceRevision`, {
      min: 0,
    }),
    override: parseOverride(record['override'], `${where}.override`),
    settings: parseSettings(record['settings'], `${where}.settings`),
    selections: parseSelections(record['selections'], `${where}.selections`),
    schedule: parseSchedule(record['schedule'], `${where}.schedule`),
    metadata: parseMetadata(record['metadata'], `${where}.metadata`),
    saved: parseGenerationRef(record['saved'], `${where}.saved`),
    apply: parseApplyState(record['apply'], `${where}.apply`),
  };
}

/** Validate an already-decoded state object. */
export function parseStateV2(value: unknown, where = 'state/current.json'): StateV2 {
  const record = expectObject(value, where, [
    'schemaVersion',
    'revision',
    'activeProfileId',
    'activeGenerationId',
    'lastCommittedOperationId',
    'updatedAt',
    'profiles',
  ]);
  const schemaVersion = expectInteger(record['schemaVersion'], `${where}.schemaVersion`);
  if (schemaVersion !== STATE_SCHEMA_VERSION) {
    throw new StateV2Error(
      `${where}: unsupported state schema version ${String(schemaVersion)} ` +
        `(this build understands ${String(STATE_SCHEMA_VERSION)} only)`,
    );
  }
  let revision: Revision;
  try {
    revision = assertRevision(record['revision'], `${where}.revision`);
  } catch (error) {
    throw new StateV2Error(messageOf(error), { cause: error });
  }

  const profilesRecord = expectObject(record['profiles'], `${where}.profiles`);
  const profiles: Record<string, ProfileRecordV2> = {};
  for (const [key, entry] of Object.entries(profilesRecord)) {
    const profile = parseProfileRecord(entry, `${where}.profiles.${key}`);
    if (key !== profile.profileId) {
      throw new StateV2Error(
        `${where}.profiles: key ${JSON.stringify(key)} does not match profileId ${profile.profileId}`,
      );
    }
    profiles[key] = profile;
  }

  const activeProfileId =
    record['activeProfileId'] === null
      ? null
      : expectProfileId(record['activeProfileId'], `${where}.activeProfileId`);
  if (activeProfileId !== null && profiles[activeProfileId] === undefined) {
    throw new StateV2Error(
      `${where}.activeProfileId: ${activeProfileId} is not a profile in this state`,
    );
  }

  const activeGenerationId =
    record['activeGenerationId'] === null
      ? null
      : expectGenerationId(
          record['activeGenerationId'],
          `${where}.activeGenerationId`,
        );
  if (activeGenerationId === null && activeProfileId !== null) {
    const apply = profiles[activeProfileId]?.apply;
    if (apply?.kind === 'applied' || apply?.kind === 'unconfirmed') {
      throw new StateV2Error(
        `${where}: activeProfileId is set to an applied profile but activeGenerationId is null`,
      );
    }
  }

  let lastCommittedOperationId: string | null = null;
  if (record['lastCommittedOperationId'] !== null) {
    const id = expectString(
      record['lastCommittedOperationId'],
      `${where}.lastCommittedOperationId`,
    );
    if (!isOperationId(id)) {
      throw new JsonShapeError(
        `${where}.lastCommittedOperationId: expected an operation ID (op_<epoch>_<nonce>)`,
      );
    }
    lastCommittedOperationId = id;
  }

  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    revision,
    activeProfileId,
    activeGenerationId,
    lastCommittedOperationId,
    updatedAt: expectTimestamp(record['updatedAt'], `${where}.updatedAt`),
    profiles,
  };
}

/** Parse `state/current.json` text. */
export function parseStateV2Text(
  text: string,
  where = 'state/current.json',
): StateV2 {
  return parseStateV2(parseJsonObject(text, where), where);
}

/** Read `state/current.json`; missing returns `undefined` and creates nothing. */
export function readStateV2(path: string): StateV2 | undefined {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new StateV2Error(
      `Failed to read state ${path}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  try {
    return parseStateV2Text(text, path);
  } catch (error) {
    throw new StateV2Error(`Failed to parse state ${path}: ${messageOf(error)}`, {
      cause: error,
    });
  }
}

/** Serialize a validated state as stable JSON. */
export function serializeStateV2(state: StateV2): string {
  const validated = parseStateV2(state, 'state/current.json');
  return `${JSON.stringify(validated, null, 2)}\n`;
}

/** Initial state written by an explicit setup; revision starts at 1. */
export function emptyStateV2(now: string): StateV2 {
  const validatedNow = expectTimestamp(now, 'now');
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    revision: 1,
    activeProfileId: null,
    activeGenerationId: null,
    lastCommittedOperationId: null,
    updatedAt: validatedNow,
    profiles: {},
  };
}

/** Copy of `state` with the next revision and a new timestamp. */
export function bumpStateRevision(state: StateV2, now: string): StateV2 {
  const validatedNow = expectTimestamp(now, 'now');
  return {
    ...state,
    revision: nextRevision(state.revision),
    updatedAt: validatedNow,
  };
}
