/**
 * Managed per-profile override assets (design §5, task 4.3).
 *
 * Assets are content-addressed below `profiles/<id>/assets/`:
 *   <digest>.yaml + <digest>.json          plain / mixin
 *   scripts/<bundle-digest>/<entry> + ...  script bundle (relative deps kept)
 *
 * Importing copies the content; editing the original file never changes an
 * already imported version. Two profiles may bind identical content, but their
 * stored copies and bindings are independent. A script bundle with a missing
 * relative dependency is refused before it can be bound.
 */

import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { parseDocument } from 'yaml';

import { writeAtomicDetailed, type AtomicIo } from '../config/atomic.js';
import {
  PRIVATE_FILE_MODE,
  ensurePrivateDir,
  profileAssetsDir,
  resolveWithin,
} from '../config/instance.js';
import { isSingBoxDocument, SING_BOX_REFUSAL } from '../config/profile.js';
import type { InstanceLockOptions } from '../config/publish-lock.js';
import {
  MANAGED_SETTING_KEYS,
  readStateV2,
  type OverrideBinding,
  type ProfileRecordV2,
} from '../config/state-v2.js';
import { isProfileId } from '../config/ids.js';
import { assertPrivateUserConfigFile, resolveUserConfigPath } from '../config/user-config.js';
import { canonicalJson } from '../config/json.js';
import { SUPPORTED_KEYS } from '../extensions/mixin.js';
import { commitStateChange, type StateCommitResult } from './state-commit.js';
import type { GenerationAssetInput } from './generation.js';

export type OverrideAssetKind = 'plain' | 'script' | 'mixin';

export class OverrideError extends Error {
  readonly code:
    | 'invalid_asset'
    | 'missing_dependency'
    | 'asset_not_found'
    | 'asset_kind_mismatch'
    | 'profile_not_found'
    | 'state_missing'
    | 'source_unreadable';
  constructor(code: OverrideError['code'], message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'OverrideError';
    this.code = code;
  }
}

export interface OverrideFile {
  readonly path: string;
  readonly digest: string;
  readonly bytes: number;
}

export interface OverrideAssetRecord {
  readonly schemaVersion: 1;
  readonly kind: OverrideAssetKind;
  readonly assetId: string;
  readonly entryName: string | null;
  readonly entryDigest: string;
  readonly files: readonly OverrideFile[];
  readonly createdAt: string;
  /**
   * Where this asset was imported from, when the caller knew. It lets a profile
   * follow an edited source file without guessing paths, and lets the UI show
   * drift. Older manifests have no origin and stay readable.
   */
  readonly origin?: OverrideAssetOrigin;
}

export interface OverrideAssetOrigin {
  readonly path: string;
  readonly importedAt: string;
}

export interface ImportOverrideRequest {
  readonly profileId: string;
  readonly kind: OverrideAssetKind;
  readonly bytes: Uint8Array;
  /** Script bundle resources, relative to the entry's directory. */
  readonly resources?: readonly { readonly path: string; readonly bytes: Uint8Array }[];
  readonly entryName?: string;
  readonly now?: string;
  readonly operationId?: string;
  readonly expectedRevision?: number;
  readonly bind?: boolean;
  /** Source file this asset was copied from; recorded, never re-read here. */
  readonly origin?: { readonly path: string };
}

export interface ImportedOverrideAsset {
  readonly assetId: string;
  readonly record: OverrideAssetRecord;
  readonly entryPath: string | null;
  readonly state: StateCommitResult | null;
}

const MAX_SCRIPT_BYTES = 4 * 1024 * 1024;
const MAX_RESOURCE_FILES = 128;
const MAX_RESOURCE_BYTES = 16 * 1024 * 1024;
const MANAGED_KEYS = new Set(MANAGED_SETTING_KEYS);

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function digest(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function parseMapping(bytes: Uint8Array, label: string): Record<string, unknown> {
  let document;
  try {
    document = parseDocument(Buffer.from(bytes).toString('utf8'));
  } catch (error) {
    throw new OverrideError('invalid_asset', `${label}: invalid YAML: ${messageOf(error)}`, {
      cause: error,
    });
  }
  if (document.errors.length > 0) {
    throw new OverrideError(
      'invalid_asset',
      `${label}: invalid YAML: ${document.errors[0]?.message ?? 'parse error'}`,
    );
  }
  const value = document.toJS({ mapAsMap: false });
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new OverrideError('invalid_asset', `${label}: expected a YAML mapping`);
  }
  if (isSingBoxDocument(value)) {
    // Binding a sing-box document as the running config is the other way to
    // "enable" one, so it gets the same explicit refusal (spec: mihomo-only).
    throw new OverrideError('invalid_asset', `${label}: ${SING_BOX_REFUSAL}`);
  }
  return value as Record<string, unknown>;
}

function validateResourcePath(path: string): string {
  if (path === '' || path.length > 256) {
    throw new OverrideError('invalid_asset', 'script resource path is empty or too long');
  }
  if (isAbsolute(path) || path.startsWith('~') || path.includes('\\') || path.includes('\u0000')) {
    throw new OverrideError(
      'invalid_asset',
      `script resource path must be relative: ${JSON.stringify(path)}`,
    );
  }
  const parts = path.replace(/^\.\//, '').split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new OverrideError(
      'invalid_asset',
      `script resource path must stay inside the bundle: ${JSON.stringify(path)}`,
    );
  }
  return parts.join('/');
}

/** A follow source is an operator-chosen absolute path, never a relative guess. */
function validateOriginPath(path: string): string {
  if (path === '' || path.length > 4096) {
    throw new OverrideError('invalid_asset', 'import source path is empty or too long');
  }
  if (!path.startsWith('/') || path.includes('\u0000') || /[\r\n]/.test(path)) {
    throw new OverrideError(
      'invalid_asset',
      `import source path must be an absolute path without control characters: ${JSON.stringify(path)}`,
    );
  }
  return path;
}

const STATIC_IMPORT = /(?:from\s*|import\s*\(\s*)['"](\.[^'"]+)['"]/g;

function staticRelativeImports(text: string): readonly string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(STATIC_IMPORT)) {
    const specifier = match[1];
    if (specifier !== undefined) found.add(specifier);
  }
  return [...found].sort();
}

function normalizeImport(fromDir: string, specifier: string): string | null {
  const joined = fromDir === '' ? specifier : `${fromDir}/${specifier}`;
  const parts: string[] = [];
  for (const part of joined.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join('/');
}

export interface OverrideServiceDeps {
  readonly now?: () => Date;
  readonly io?: AtomicIo;
  readonly lockOptions?: InstanceLockOptions;
  readonly userConfigPath?: string;
}

export interface ConventionalScriptStatus {
  readonly enabled: boolean;
  readonly file: string;
  readonly readable: boolean;
}

export interface ConventionalScriptSnapshot extends ConventionalScriptStatus {
  readonly digest: string | null;
  readonly error: string | null;
}

/** Merge one newly selected slot without dropping the other override kinds. */
export function mergeOverrideBinding(
  current: OverrideBinding,
  kind: Exclude<OverrideBinding['kind'], 'none'>,
  assetId: string,
): OverrideBinding {
  const slots = bindingSlots(current);
  slots[kind] = assetId;
  const primary = slots.plain !== null ? 'plain' : slots.script !== null ? 'script' : 'mixin';
  return {
    kind: primary,
    assetId: slots[primary] as string,
    ...(primary === 'plain' || slots.plain === null
      ? {}
      : { plainAssetId: slots.plain }),
    ...(primary === 'script' || slots.script === null
      ? {}
      : { scriptAssetId: slots.script }),
    ...(primary === 'mixin' || slots.mixin === null
      ? {}
      : { mixinAssetId: slots.mixin }),
  };
}

export type OverrideSlot = 'plain' | 'script' | 'mixin';

/**
 * Clear one override slot and keep every other kind bound. Stopping a script
 * must not drop the plain override or the mixin the user still relies on.
 */
export function dropOverrideSlot(
  current: OverrideBinding,
  slot: OverrideSlot,
): OverrideBinding {
  const slots = bindingSlots(current);
  slots[slot] = null;
  const primary: OverrideSlot | null =
    slots.plain !== null ? 'plain' : slots.script !== null ? 'script' : slots.mixin !== null ? 'mixin' : null;
  if (primary === null) return { kind: 'none', assetId: null };
  const value = slots[primary] as string;
  return {
    kind: primary,
    assetId: value,
    ...(primary === 'plain' || slots.plain === null ? {} : { plainAssetId: slots.plain }),
    ...(primary === 'script' || slots.script === null ? {} : { scriptAssetId: slots.script }),
    ...(primary === 'mixin' || slots.mixin === null ? {} : { mixinAssetId: slots.mixin }),
  };
}

function bindingSlots(binding: OverrideBinding): {
  plain: string | null;
  script: string | null;
  mixin: string | null;
} {
  const slots = {
    plain: binding.plainAssetId ?? null,
    script: binding.scriptAssetId ?? null,
    mixin: binding.mixinAssetId ?? null,
  };
  if (binding.kind !== 'none') {
    const current = slots[binding.kind];
    if (current === null && binding.assetId !== null) {
      slots[binding.kind] = binding.assetId;
    }
  }
  return slots;
}

export interface FollowPolicy {
  readonly schemaVersion: 1;
  readonly script: FollowSource | null;
}

export interface FollowSource {
  readonly enabled: boolean;
  readonly path: string;
  readonly enabledAt: string;
  readonly digestAtImport: string;
}

/** Read-only view of the follow policy plus the digests that matter. */
export interface FollowStatus {
  readonly enabled: boolean;
  readonly path: string | null;
  readonly digestAtImport: string | null;
  readonly currentDigest: string | null;
  readonly drifted: boolean;
  readonly unreadable: boolean;
}

export type ScriptDriftKind = 'none' | 'changed' | 'unreadable';

export interface ScriptDrift {
  readonly kind: ScriptDriftKind;
  readonly path?: string;
  readonly previousDigest?: string;
  readonly digest?: string;
  readonly assetId?: string;
  readonly reason?: string;
}

export interface GeneratedOverrideInputs {
  readonly plain: GenerationAssetInput | null;
  readonly script: (GenerationAssetInput & { entryPath?: string }) | null;
  readonly mixin: GenerationAssetInput | null;
}

export interface ResolvedScriptInputs {
  readonly inputs: GeneratedOverrideInputs;
  /** The binding the caller must commit alongside a successful publish. */
  readonly binding: OverrideBinding;
  readonly drift: ScriptDrift;
  /** Asset created by this resolution, so a failure can drop it again. */
  readonly importedAssetId: string | null;
}

export interface FollowChange {
  readonly profileId: string;
  readonly enabled: boolean;
  /** Explicit source path; omitted means "use the bound asset's origin". */
  readonly path?: string;
  readonly binding: OverrideBinding;
}

export class OverrideService {
  readonly instanceRoot: string;
  readonly userConfigPath: string;
  private readonly deps: OverrideServiceDeps;

  constructor(instanceRoot: string, deps: OverrideServiceDeps = {}) {
    this.instanceRoot = instanceRoot;
    this.deps = deps;
    this.userConfigPath = deps.userConfigPath ?? resolveUserConfigPath();
  }

  private now(): string {
    return (this.deps.now === undefined ? new Date() : this.deps.now()).toISOString();
  }

  private write(path: string, bytes: Uint8Array | string): void {
    writeAtomicDetailed(path, bytes, {
      defaultMode: PRIVATE_FILE_MODE,
      ...(this.deps.io === undefined ? {} : { io: this.deps.io }),
    });
  }

  private assetDir(profileId: string): string {
    const directory = profileAssetsDir(this.instanceRoot, profileId);
    ensurePrivateDir(directory);
    return directory;
  }

  /** Import (copy) one asset; returns its binding digest and manifest record. */
  async importAsset(request: ImportOverrideRequest): Promise<ImportedOverrideAsset> {
    const state = readStateV2(resolveWithin(this.instanceRoot, 'state', 'current.json'));
    if (state === undefined) {
      throw new OverrideError('state_missing', 'authoritative state is missing');
    }
    if (state.profiles[request.profileId] === undefined) {
      throw new OverrideError(
        'profile_not_found',
        `profile ${request.profileId} is not present`,
      );
    }
    const directory = this.assetDir(request.profileId);
    const createdAt = request.now ?? this.now();
    // Managed assets are content-addressed and immutable: re-importing identical
    // bytes must not rewrite the record (that would silently drop a recorded
    // origin just because this caller did not pass one).
    const originField: { readonly origin?: OverrideAssetOrigin } =
      request.origin === undefined
        ? {}
        : { origin: { path: validateOriginPath(request.origin.path), importedAt: createdAt } };

    if (request.kind === 'plain' || request.kind === 'mixin') {
      const mapping = parseMapping(request.bytes, request.kind);
      if (request.kind === 'plain') {
        for (const key of MANAGED_KEYS) {
          if (Object.prototype.hasOwnProperty.call(mapping, key)) {
            throw new OverrideError(
              'invalid_asset',
              `plain override must not set the instance-managed key ${JSON.stringify(key)}`,
            );
          }
        }
      } else {
        for (const key of Object.keys(mapping)) {
          if (!(SUPPORTED_KEYS as readonly string[]).includes(key)) {
            throw new OverrideError(
              'invalid_asset',
              `mixin key ${JSON.stringify(key)} is not supported`,
            );
          }
        }
      }
      const assetId = digest(request.bytes);
      const existing = this.existingAsset(request.profileId, assetId);
      if (existing !== null) {
        const committed =
          request.bind === true
            ? await this.bind({
                profileId: request.profileId,
                kind: request.kind,
                assetId,
                expectedRevision: request.expectedRevision as number,
                operationId: request.operationId as string,
              })
            : null;
        return { assetId, record: existing.record, entryPath: null, state: committed };
      }
      const record: OverrideAssetRecord = {
        schemaVersion: 1,
        kind: request.kind,
        assetId,
        entryName: null,
        entryDigest: assetId,
        files: [{ path: `${assetId}.yaml`, digest: assetId, bytes: request.bytes.byteLength }],
        createdAt,
        ...originField,
      };
      this.write(resolveWithin(directory, `${assetId}.yaml`), request.bytes);
      this.write(
        resolveWithin(directory, `${assetId}.json`),
        `${JSON.stringify(record, null, 2)}\n`,
      );
      const committed =
        request.bind === true
          ? await this.bind({
              profileId: request.profileId,
              kind: request.kind,
              assetId,
              expectedRevision: request.expectedRevision as number,
              operationId: request.operationId as string,
            })
          : null;
      return { assetId, record, entryPath: null, state: committed };
    }

    // Script bundle.
    if (request.bytes.byteLength === 0 || request.bytes.byteLength > MAX_SCRIPT_BYTES) {
      throw new OverrideError(
        'invalid_asset',
        `script entry must be 1..${String(MAX_SCRIPT_BYTES)} bytes`,
      );
    }
    const entryName = validateResourcePath(request.entryName ?? 'entry.mjs');
    const resources = request.resources ?? [];
    if (resources.length > MAX_RESOURCE_FILES) {
      throw new OverrideError('invalid_asset', 'too many script resource files');
    }
    let total = request.bytes.byteLength;
    const files = new Map<string, { read: () => Uint8Array; digest: string }>();
    files.set(entryName, {
      read: () => request.bytes,
      digest: digest(request.bytes),
    });
    for (const resource of resources) {
      const path = validateResourcePath(resource.path);
      if (path === entryName) {
        throw new OverrideError('invalid_asset', 'a resource may not replace the entry');
      }
      if (files.has(path)) {
        throw new OverrideError('invalid_asset', `duplicate resource path ${path}`);
      }
      if (resource.bytes.byteLength > MAX_RESOURCE_BYTES) {
        throw new OverrideError('invalid_asset', `resource ${path} is too large`);
      }
      total += resource.bytes.byteLength;
      if (total > MAX_RESOURCE_BYTES) {
        throw new OverrideError('invalid_asset', 'script bundle is too large');
      }
      files.set(path, { read: () => resource.bytes, digest: digest(resource.bytes) });
    }
    const entryDir = entryName.includes('/')
      ? entryName.slice(0, entryName.lastIndexOf('/'))
      : '';
    const entryText = Buffer.from(request.bytes).toString('utf8');
    for (const specifier of staticRelativeImports(entryText)) {
      const target = normalizeImport(entryDir, specifier);
      if (target === null || !files.has(target)) {
        throw new OverrideError(
          'missing_dependency',
          `script entry imports ${JSON.stringify(specifier)} but no resource provides ${JSON.stringify(
            target ?? specifier,
          )}; refusing to bind an incomplete bundle`,
        );
      }
    }
    const sorted = [...files.entries()].sort(([a], [b]) => a.localeCompare(b));
    const assetId = digest(
      canonicalJson({
        entry: entryName,
        files: sorted.map(([path, file]) => ({ path, digest: file.digest })),
      }),
    );
    const already = this.existingAsset(request.profileId, assetId);
    if (already !== null) {
      const committed =
        request.bind === true
          ? await this.bind({
              profileId: request.profileId,
              kind: 'script',
              assetId,
              expectedRevision: request.expectedRevision as number,
              operationId: request.operationId as string,
            })
          : null;
      return {
        assetId,
        record: already.record,
        entryPath: already.entryPath,
        state: committed,
      };
    }
    const bundleDir = resolveWithin(directory, 'scripts', assetId);
    ensurePrivateDir(bundleDir);
    const recordFiles: OverrideFile[] = [];
    for (const [path, file] of sorted) {
      const bytes = file.read();
      this.write(resolveWithin(bundleDir, ...path.split('/')), bytes);
      recordFiles.push({ path, digest: file.digest, bytes: bytes.byteLength });
    }
    const record: OverrideAssetRecord = {
      schemaVersion: 1,
      kind: 'script',
      assetId,
      entryName,
      entryDigest: digest(request.bytes),
      files: recordFiles,
      createdAt,
      ...originField,
    };
    this.write(
      resolveWithin(bundleDir, 'manifest.json'),
      `${JSON.stringify(record, null, 2)}\n`,
    );
    const entryPath = resolveWithin(bundleDir, ...entryName.split('/'));
    const committed =
      request.bind === true
        ? await this.bind({
            profileId: request.profileId,
            kind: 'script',
            assetId,
            expectedRevision: request.expectedRevision as number,
            operationId: request.operationId as string,
          })
        : null;
    return { assetId, record, entryPath, state: committed };
  }

  /** The stored asset with this digest, or null when it is not present yet. */
  private existingAsset(
    profileId: string,
    assetId: string,
  ): { readonly record: OverrideAssetRecord; readonly entryPath: string | null } | null {
    try {
      return this.readAsset(profileId, assetId);
    } catch (error) {
      if (error instanceof OverrideError && error.code === 'asset_not_found') return null;
      throw error;
    }
  }

  /** Read a stored asset by binding digest. */
  readAsset(
    profileId: string,
    assetId: string,
  ): { readonly record: OverrideAssetRecord; readonly entryPath: string | null } {
    const directory = profileAssetsDir(this.instanceRoot, profileId);
    for (const candidate of [
      resolveWithin(directory, `${assetId}.json`),
      resolveWithin(directory, 'scripts', assetId, 'manifest.json'),
    ]) {
      try {
        const value = JSON.parse(readFileSync(candidate, 'utf8')) as unknown;
        const record = value as OverrideAssetRecord;
        if (record.assetId !== assetId) continue;
        const entryPath =
          record.entryName === null
            ? null
            : resolveWithin(
                directory,
                'scripts',
                assetId,
                ...record.entryName.split('/'),
              );
        return { record, entryPath };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw new OverrideError(
          'invalid_asset',
          `managed asset ${assetId} for ${profileId} is corrupt: ${messageOf(error)}`,
          { cause: error },
        );
      }
    }
    throw new OverrideError(
      'asset_not_found',
      `no managed asset ${assetId} for profile ${profileId}`,
    );
  }

  /** Build generator inputs for every independent slot in a binding. */
  bindingInputs(
    profileId: string,
    binding: OverrideBinding,
  ): {
    plain: GenerationAssetInput | null;
    script: (GenerationAssetInput & { entryPath?: string }) | null;
    mixin: GenerationAssetInput | null;
  } {
    const slots = bindingSlots(binding);
    const directory = profileAssetsDir(this.instanceRoot, profileId);
    const inputs: {
      plain: GenerationAssetInput | null;
      script: (GenerationAssetInput & { entryPath?: string }) | null;
      mixin: GenerationAssetInput | null;
    } = { plain: null, script: null, mixin: null };
    for (const kind of ['plain', 'script', 'mixin'] as const) {
      const assetId = slots[kind];
      if (assetId === null) continue;
      const { record, entryPath } = this.readAsset(profileId, assetId);
      if (record.kind !== kind) {
        throw new OverrideError(
          'asset_kind_mismatch',
          `binding slot ${kind} references a ${record.kind} asset ${assetId}`,
        );
      }
      const bytes =
        kind === 'script'
          ? readFileSync(entryPath as string)
          : readFileSync(resolveWithin(directory, `${record.assetId}.yaml`));
      if (kind === 'script') {
        inputs.script = {
          bytes,
          digest: record.assetId,
          ...(entryPath === null ? {} : { entryPath }),
        };
      } else {
        inputs[kind] = { bytes, digest: record.assetId };
      }
    }
    const conventional = this.readConventionalScript(profileId);
    if (conventional !== null) {
      // The stable-ID sibling file has precedence over the explicit managed
      // script slot, while plain and mixin bindings remain independent. It is
      // read at generation time so a renamed profile keeps the same binding.
      inputs.script = {
        bytes: conventional.bytes,
        digest: conventional.digest,
      };
    }
    return inputs;
  }

  /** Safe, bounded read state for the convention-named sibling script. */
  conventionalScriptSnapshot(profileId: string): ConventionalScriptSnapshot {
    const path = this.conventionalScriptPath(profileId);
    try {
      lstatSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return {
          enabled: false,
          file: basename(path),
          readable: true,
          digest: null,
          error: null,
        };
      }
      throw new OverrideError('source_unreadable', `conventional script ${basename(path)} cannot be inspected`, { cause: error });
    }
    try {
      const script = this.readConventionalScript(profileId);
      if (script === null) {
        return {
          enabled: false,
          file: basename(path),
          readable: true,
          digest: null,
          error: null,
        };
      }
      return {
        enabled: true,
        file: basename(path),
        readable: true,
        digest: script.digest,
        error: null,
      };
    } catch (error) {
      return {
        enabled: true,
        file: basename(path),
        readable: false,
        digest: null,
        error: error instanceof Error ? error.message : 'conventional script cannot be read',
      };
    }
  }

  /** Safe, bounded status for the convention-named sibling script. */
  conventionalScriptStatus(profileId: string): ConventionalScriptStatus {
    const { enabled, file, readable } = this.conventionalScriptSnapshot(profileId);
    return { enabled, file, readable };
  }

  private hasConventionalScript(profileId: string): boolean {
    const path = this.conventionalScriptPath(profileId);
    try {
      lstatSync(path);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw new OverrideError('source_unreadable', `conventional script ${basename(path)} cannot be inspected`, { cause: error });
    }
  }

  private conventionalScriptPath(profileId: string): string {
    if (!isProfileId(profileId)) {
      throw new OverrideError('invalid_asset', 'conventional script requires a stable profile ID');
    }
    return join(dirname(this.userConfigPath), `${profileId}.js`);
  }

  private readConventionalScript(
    profileId: string,
  ): { readonly path: string; readonly bytes: Buffer; readonly digest: string } | null {
    const path = this.conventionalScriptPath(profileId);
    let info;
    try {
      info = lstatSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new OverrideError('source_unreadable', `conventional script ${basename(path)} cannot be inspected`, { cause: error });
    }
    if (info.size === 0 || info.size > MAX_SCRIPT_BYTES) {
      throw new OverrideError(
        'invalid_asset',
        `conventional script ${basename(path)} must be 1..${String(MAX_SCRIPT_BYTES)} bytes`,
      );
    }
    try {
      assertPrivateUserConfigFile(path);
      const bytes = readFileSync(path);
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_SCRIPT_BYTES) {
        throw new OverrideError(
          'invalid_asset',
          `conventional script ${basename(path)} must be 1..${String(MAX_SCRIPT_BYTES)} bytes`,
        );
      }
      return { path, bytes, digest: digest(bytes) };
    } catch (error) {
      if (error instanceof OverrideError) throw error;
      throw new OverrideError(
        'source_unreadable',
        `conventional script ${basename(path)} must be a private user-owned regular file`,
        { cause: error },
      );
    }
  }

  /** Persist a binding (state-only; regeneration/publish is task 4.4). */
  async bind(input: {
    readonly profileId: string;
    readonly kind: OverrideBinding['kind'];
    readonly assetId: string | null;
    readonly expectedRevision: number;
    readonly operationId: string;
  }): Promise<StateCommitResult> {
    if (input.kind !== 'none') {
      const { record } = this.readAsset(input.profileId, input.assetId as string);
      if (record.kind !== input.kind) {
        throw new OverrideError(
          'asset_kind_mismatch',
          `cannot bind ${input.kind} to a ${record.kind} asset`,
        );
      }
    }
    return commitStateChange({
      instanceRoot: this.instanceRoot,
      expectedRevision: input.expectedRevision,
      operationId: input.operationId,
      change: (state) => {
        const profile = state.profiles[input.profileId];
        if (profile === undefined) {
          throw new OverrideError(
            'profile_not_found',
            `profile ${input.profileId} is not present`,
          );
        }
        let override: OverrideBinding;
        if (input.kind === 'none') {
          override = { kind: 'none', assetId: null };
        } else {
          override = mergeOverrideBinding(
            profile.override,
            input.kind,
            input.assetId as string,
          );
        }
        const updated: ProfileRecordV2 = { ...profile, override };
        return {
          profiles: { ...state.profiles, [input.profileId]: updated },
        };
      },
      now: this.now(),
      ...(this.deps.io === undefined ? {} : { io: this.deps.io }),
      ...(this.deps.lockOptions === undefined
        ? {}
        : { lockOptions: this.deps.lockOptions }),
    });
  }

  /** Persist a slot removal (state-only; regeneration/publish is task 4.4). */
  async disableSlot(input: {
    readonly profileId: string;
    readonly slot: OverrideSlot;
    readonly expectedRevision: number;
    readonly operationId: string;
  }): Promise<StateCommitResult> {
    return commitStateChange({
      instanceRoot: this.instanceRoot,
      expectedRevision: input.expectedRevision,
      operationId: input.operationId,
      change: (state) => {
        const profile = state.profiles[input.profileId];
        if (profile === undefined) {
          throw new OverrideError(
            'profile_not_found',
            `profile ${input.profileId} is not present`,
          );
        }
        const override = dropOverrideSlot(profile.override, input.slot);
        return {
          profiles: {
            ...state.profiles,
            [input.profileId]: { ...profile, override },
          },
        };
      },
      now: this.now(),
      ...(this.deps.io === undefined ? {} : { io: this.deps.io }),
      ...(this.deps.lockOptions === undefined
        ? {}
        : { lockOptions: this.deps.lockOptions }),
    });
  }

  /** List managed assets for a profile. */
  listAssets(profileId: string): readonly string[] {
    const directory = profileAssetsDir(this.instanceRoot, profileId);
    try {
      return readdirSync(directory).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  /** List the imported asset records, including script bundle directories. */
  listAssetRecords(profileId: string): readonly OverrideAssetRecord[] {
    const directory = profileAssetsDir(this.instanceRoot, profileId);
    const candidates: string[] = [];
    for (const name of this.listAssets(profileId)) {
      if (name.endsWith('.json')) {
        candidates.push(name.slice(0, -'.json'.length));
      } else if (name === 'scripts') {
        try {
          for (const entry of readdirSync(resolveWithin(directory, 'scripts')).sort()) {
            candidates.push(entry);
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
    }
    const records: OverrideAssetRecord[] = [];
    for (const assetId of candidates) {
      try {
        records.push(this.readAsset(profileId, assetId).record);
      } catch (error) {
        if (error instanceof OverrideError) continue;
        throw error;
      }
    }
    return records;
  }

  // ------------------------------------------------------------ follow source

  private followFile(profileId: string): string {
    return resolveWithin(profileAssetsDir(this.instanceRoot, profileId), 'follow.json');
  }

  /**
   * Read the follow policy. A missing file means "not following"; a corrupt one
   * is an error, because silently treating it as off would hide a broken promise
   * the operator explicitly made.
   */
  readFollow(profileId: string): FollowPolicy | null {
    const file = this.followFile(profileId);
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new OverrideError(
        'state_missing',
        `follow policy ${file} cannot be read: ${messageOf(error)}`,
        { cause: error },
      );
    }
    let value: unknown;
    try {
      value = JSON.parse(text) as unknown;
    } catch (error) {
      throw new OverrideError(
        'invalid_asset',
        `follow policy ${file} is not valid JSON: ${messageOf(error)}`,
        { cause: error },
      );
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new OverrideError('invalid_asset', `follow policy ${file} is not an object`);
    }
    const record = value as Record<string, unknown>;
    if (record['schemaVersion'] !== 1) {
      throw new OverrideError(
        'invalid_asset',
        `follow policy ${file} has an unsupported schemaVersion`,
      );
    }
    const script = record['script'];
    if (script === null || script === undefined) return { schemaVersion: 1, script: null };
    if (typeof script !== 'object' || Array.isArray(script)) {
      throw new OverrideError('invalid_asset', `follow policy ${file} has no script block`);
    }
    const block = script as Record<string, unknown>;
    if (
      typeof block['enabled'] !== 'boolean' ||
      typeof block['path'] !== 'string' ||
      typeof block['enabledAt'] !== 'string' ||
      typeof block['digestAtImport'] !== 'string'
    ) {
      throw new OverrideError('invalid_asset', `follow policy ${file} is incomplete`);
    }
    return {
      schemaVersion: 1,
      script: {
        enabled: block['enabled'],
        path: validateOriginPath(block['path']),
        enabledAt: block['enabledAt'],
        digestAtImport: block['digestAtImport'],
      },
    };
  }

  private writeFollow(profileId: string, policy: FollowPolicy): void {
    this.assetDir(profileId);
    this.write(this.followFile(profileId), `${JSON.stringify(policy, null, 2)}\n`);
  }

  /**
   * Enable or disable following a source file. Enabling records the current
   * content digest, so the first generation after an edit can tell drift from
   * "nothing changed yet". Disabling keeps the bound asset untouched.
   */
  setFollow(input: FollowChange): FollowPolicy {
    if (!input.enabled) {
      const policy: FollowPolicy = { schemaVersion: 1, script: null };
      this.writeFollow(input.profileId, policy);
      return policy;
    }
    const path = input.path ?? this.originPathOf(input.profileId, input.binding);
    if (path === null) {
      throw new OverrideError(
        'invalid_asset',
        'no follow source: import the script with its path first (import --file records the origin)',
      );
    }
    const target = validateOriginPath(path);
    let bytes: Buffer;
    try {
      bytes = readFileSync(target);
    } catch (error) {
      throw new OverrideError(
        'invalid_asset',
        `follow source ${target} is not readable: ${messageOf(error)}`,
        { cause: error },
      );
    }
    const policy: FollowPolicy = {
      schemaVersion: 1,
      script: {
        enabled: true,
        path: target,
        enabledAt: this.now(),
        digestAtImport: digest(bytes),
      },
    };
    this.writeFollow(input.profileId, policy);
    return policy;
  }

  /** The origin path of the profile's bound script asset, if it recorded one. */
  private originPathOf(profileId: string, binding: OverrideBinding): string | null {
    const assetId = bindingSlots(binding).script;
    if (assetId === null) return null;
    try {
      return this.readAsset(profileId, assetId).record.origin?.path ?? null;
    } catch {
      return null;
    }
  }

  /** Status for the overrides view: never writes, never executes the script. */
  followStatus(profileId: string, binding: OverrideBinding): FollowStatus {
    if (this.hasConventionalScript(profileId)) {
      return {
        enabled: false,
        path: null,
        digestAtImport: null,
        currentDigest: null,
        drifted: false,
        unreadable: false,
      };
    }
    const policy = this.readFollow(profileId);
    const script = policy?.script ?? null;
    if (script === null || !script.enabled) {
      return {
        enabled: false,
        path: null,
        digestAtImport: null,
        currentDigest: null,
        drifted: false,
        unreadable: false,
      };
    }
    let currentDigest: string | null = null;
    let unreadable = false;
    try {
      currentDigest = digest(readFileSync(script.path));
    } catch {
      unreadable = true;
    }
    const boundAssetId = bindingSlots(binding).script;
    let boundDigest: string | null = null;
    if (boundAssetId !== null) {
      try {
        boundDigest = this.readAsset(profileId, boundAssetId).record.entryDigest;
      } catch {
        boundDigest = null;
      }
    }
    return {
      enabled: true,
      path: script.path,
      digestAtImport: script.digestAtImport,
      currentDigest,
      drifted: currentDigest !== null && boundDigest !== null && currentDigest !== boundDigest,
      unreadable,
    };
  }

  /**
   * Resolve the script slot for a generation.
   *
   * Without a follow policy this is exactly `bindingInputs`. With one, the
   * source is re-read here: unchanged content reuses the bound asset, changed
   * content becomes a new managed asset (recorded with its origin) and the
   * caller commits the returned binding only if the publish succeeds.
   */
  async resolveScriptInput(
    profileId: string,
    binding: OverrideBinding,
  ): Promise<ResolvedScriptInputs> {
    const inputs = this.bindingInputs(profileId, binding);
    const policy = this.readFollow(profileId);
    const script = policy?.script ?? null;
    if (script === null || !script.enabled) {
      return { inputs, binding, drift: { kind: 'none' }, importedAssetId: null };
    }
    let bytes: Buffer;
    try {
      bytes = readFileSync(script.path);
    } catch (error) {
      throw new OverrideError(
        'source_unreadable',
        `follow source ${script.path} is not readable: ${messageOf(error)}`,
        { cause: error },
      );
    }
    const currentDigest = digest(bytes);
    const boundAssetId = bindingSlots(binding).script;
    let boundDigest: string | null = null;
    if (boundAssetId !== null) {
      boundDigest = this.readAsset(profileId, boundAssetId).record.entryDigest;
    }
    if (boundDigest === currentDigest) {
      return {
        inputs,
        binding,
        drift: { kind: 'none', path: script.path, digest: currentDigest },
        importedAssetId: null,
      };
    }
    const imported = await this.importAsset({
      profileId,
      kind: 'script',
      bytes,
      origin: { path: script.path },
    });
    const next = mergeOverrideBinding(binding, 'script', imported.assetId);
    return {
      inputs: this.bindingInputs(profileId, next),
      binding: next,
      drift: {
        kind: 'changed',
        path: script.path,
        ...(boundDigest === null ? {} : { previousDigest: boundDigest }),
        digest: currentDigest,
        assetId: imported.assetId,
      },
      importedAssetId: imported.assetId,
    };
  }

  /** Delete one managed asset (both layouts) if no profile binds it. */
  removeAssetIfUnreferenced(profileId: string, assetId: string): boolean {
    const state = readStateV2(resolveWithin(this.instanceRoot, 'state', 'current.json'));
    const referenced =
      state !== undefined &&
      Object.values(state.profiles).some((profile) =>
        Object.values(bindingSlots(profile.override)).includes(assetId),
      );
    if (referenced) return false;
    const directory = profileAssetsDir(this.instanceRoot, profileId);
    rmSync(resolveWithin(directory, `${assetId}.yaml`), { force: true });
    rmSync(resolveWithin(directory, `${assetId}.json`), { force: true });
    rmSync(resolveWithin(directory, 'scripts', assetId), { recursive: true, force: true });
    return true;
  }

  /**
   * Bound the number of assets a follow policy accumulates: keep the asset the
   * binding uses plus the newest other imported copy. Assets that are bound are
   * never removed.
   */
  pruneFollowAssets(profileId: string, keepAssetId: string | null): readonly string[] {
    let records: readonly OverrideAssetRecord[];
    try {
      records = this.listAssetRecords(profileId);
    } catch {
      return [];
    }
    const followed = records
      .filter((record) => record.origin !== undefined)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    // Keep the bound asset plus the newest other imported copy (so a failed run
    // still has its predecessor around); everything else goes.
    const kept = new Set<string>();
    if (keepAssetId !== null) kept.add(keepAssetId);
    for (const record of followed) {
      if (kept.size >= 2) break;
      kept.add(record.assetId);
    }
    const removed: string[] = [];
    for (const record of followed) {
      if (kept.has(record.assetId)) continue;
      if (this.removeAssetIfUnreferenced(profileId, record.assetId)) {
        removed.push(record.assetId);
      }
    }
    return removed;
  }

  /** Read the plain text of a non-script asset (preview/tests). */
  readTextAsset(profileId: string, assetId: string): string {
    const { record } = this.readAsset(profileId, assetId);
    if (record.kind === 'script') {
      throw new OverrideError('asset_kind_mismatch', 'asset is a script bundle');
    }
    return readFileSync(
      resolveWithin(profileAssetsDir(this.instanceRoot, profileId), `${assetId}.yaml`),
      'utf8',
    );
  }
}

/** Absolute path helper kept for adapters that verify bundle locations. */
export function overrideAssetDirectory(
  instanceRoot: string,
  profileId: string,
): string {
  return profileAssetsDir(instanceRoot, profileId);
}
