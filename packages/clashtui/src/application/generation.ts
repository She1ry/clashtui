/**
 * Generation building (design §5).
 *
 * A generation is one immutable, self-contained rendering of a profile:
 *
 *   source YAML -> plain override -> script v1 -> mixin -> sparse personal
 *   settings -> forced instance endpoint -> resource mapping
 *
 * The source body, the personal settings and every intermediate asset stay
 * separate: the generation is the only place where they are combined, and an
 * existing generation is never overwritten. Managed assets live in
 * `profiles/<id>/assets/<sha256>` (content-addressed, so two profiles may bind
 * the same script content without sharing a mutable binding). Provider caches
 * are remapped into the generation's own `resources/` directory, so two
 * profiles with a provider of the same name and the same original path can
 * never read each other's cache.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { parseDocument } from 'yaml';

import { writeAtomicDetailed } from '../config/atomic.js';
import {
  assertId,
  newGenerationId,
  type RandomBytes,
} from '../config/ids.js';
import {
  PRIVATE_FILE_MODE,
  ensurePrivateDir,
  generationConfigPath,
  generationDir,
  generationManifestPath,
  parseControllerEndpoint,
  profileAssetsDir,
  resolveWithin,
} from '../config/instance.js';
import {
  JsonShapeError,
  expectArray,
  expectInteger,
  expectObject,
  expectString,
  expectTimestamp,
} from '../config/json.js';
import { serializeMihomoProfile } from '../config/profile.js';
import { MANAGED_SETTING_KEYS } from '../config/state-v2.js';
import {
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_TIMEOUT_MS,
  type ScriptOverrideSettings,
} from '../extensions/settings.js';
import { applyScriptOverride, scriptHookPaths } from '../extensions/script.js';
import { applyMixin } from '../extensions/mixin.js';

export const GENERATION_MANIFEST_SCHEMA_VERSION = 1;

/** Generation build failure; nothing outside the private prep area was changed. */
export class GenerationError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'GenerationError';
  }
}

type JsonMap = Record<string, unknown>;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isMap(value: unknown): value is JsonMap {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Managed asset bytes plus the digest the caller believes they have. */
export interface GenerationAssetInput {
  readonly bytes: Uint8Array;
  readonly digest: string;
}

export interface GenerationScriptInput extends GenerationAssetInput {
  readonly runtime?: string;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  /**
   * Managed entry path for a script bundle (relative imports resolve next to
   * it). When present, `digest` is the bundle binding digest and the entry
   * bytes are verified against `bytes`.
   */
  readonly entryPath?: string;
}

export interface GenerationMixinInput extends GenerationAssetInput {}

export interface GenerationPlainInput extends GenerationAssetInput {}

export interface BuildGenerationRequest {
  readonly instanceRoot: string;
  /** Managed controller endpoint forced last. */
  readonly controller: {
    readonly endpoint: string;
    readonly secret: string;
    readonly mixedPort: number;
  };
  readonly profileId: string;
  readonly profileName: string;
  readonly sourceRevision: number;
  readonly sourceText: string;
  readonly plain: GenerationPlainInput | null;
  readonly script: GenerationScriptInput | null;
  readonly mixin: GenerationMixinInput | null;
  readonly settings: Readonly<Record<string, unknown>>;
  /** Optional provider cache bytes, keyed by provider name. */
  readonly resourceFiles?: Readonly<Record<string, Uint8Array>>;
  readonly generationId?: string;
  readonly now?: string;
  readonly random?: RandomBytes;
}

export interface GenerationAssetRefs {
  readonly plain: string | null;
  readonly script: string | null;
  readonly mixin: string | null;
}

export interface GenerationResource {
  readonly kind: 'proxy-provider' | 'rule-provider';
  readonly name: string;
  /** Generation-relative managed path, always `./resources/...`. */
  readonly path: string;
  readonly type: string;
  readonly urlFingerprint: string | null;
  readonly bytes: number | null;
}

export interface GenerationCounts {
  readonly proxies: number;
  readonly proxyGroups: number;
  readonly rules: number;
  readonly proxyProviders: number;
  readonly ruleProviders: number;
}

/** `generations/<id>/manifest.json`. */
export interface GenerationManifest {
  readonly schemaVersion: 1;
  readonly generationId: string;
  readonly profileId: string;
  readonly profileName: string;
  readonly sourceRevision: number;
  readonly createdAt: string;
  readonly configDigest: string;
  readonly configBytes: number;
  readonly controller: string;
  readonly assets: GenerationAssetRefs;
  readonly resources: readonly GenerationResource[];
  readonly counts: GenerationCounts;
  readonly stages: readonly string[];
  /** Instance-managed keys a stage tried to set and were forced back. */
  readonly forcedKeys: readonly string[];
  /** Fields where saved personal settings changed an earlier stage's value. */
  readonly settingOverrides: readonly string[];
}

export interface BuiltGeneration {
  readonly generationId: string;
  readonly directory: string;
  readonly configPath: string;
  readonly manifestPath: string;
  readonly manifest: GenerationManifest;
  readonly candidate: JsonMap;
  readonly configText: string;
  readonly configDigest: string;
}

function sha256(data: Uint8Array): string {
  return sha256Hex(data);
}

function decodeUtf8(bytes: Uint8Array, where: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    throw new GenerationError(`${where}: not valid UTF-8`, { cause: error });
  }
}

function parseMappingText(text: string, where: string): JsonMap {
  let document;
  try {
    document = parseDocument(text);
  } catch (error) {
    throw new GenerationError(`${where}: failed to parse YAML: ${messageOf(error)}`, {
      cause: error,
    });
  }
  if (document.errors.length > 0) {
    throw new GenerationError(
      `${where}: failed to parse YAML: ${document.errors[0]?.message ?? 'invalid YAML'}`,
    );
  }
  const value = document.toJS({ mapAsMap: false });
  if (!isMap(value)) {
    throw new GenerationError(`${where}: expected a YAML mapping at the top level`);
  }
  return value;
}

export function assertStageDidNotChangeManagedKeys(
  before: JsonMap,
  after: JsonMap,
  where: string,
): void {
  for (const key of MANAGED_SETTING_KEYS) {
    // Controller and secret are forced back later, so a stage may touch them
    // (the manifest records it); authentication has no instance value to force.
    if (key === 'external-controller' || key === 'secret') continue;
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      throw new GenerationError(
        `${where}: ${JSON.stringify(key)} is instance-managed and cannot be changed by a profile stage`,
      );
    }
  }
}

export function assertManagedSettings(mapping: JsonMap, where: string): void {
  for (const key of MANAGED_SETTING_KEYS) {
    if (Object.prototype.hasOwnProperty.call(mapping, key)) {
      throw new GenerationError(
        `${where}: ${JSON.stringify(key)} is instance-managed and cannot be set from a profile`,
      );
    }
  }
}

/**
 * Deep merge with the documented rules: mappings merge recursively, arrays and
 * scalars replace. Values must already be JSON-compatible YAML data.
 */
export function deepMergeMappings(
  base: JsonMap,
  patch: JsonMap,
  where: string,
): JsonMap {
  const result: JsonMap = structuredClone(base);
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      throw new GenerationError(`${where}.${key}: undefined is not a YAML value`);
    }
    const existing = result[key];
    result[key] =
      isMap(value) && isMap(existing)
        ? deepMergeMappings(existing, value, `${where}.${key}`)
        : structuredClone(value);
  }
  return result;
}

function materializeAsset(
  instanceRoot: string,
  profileId: string,
  asset: GenerationAssetInput,
  extension: '.mjs' | '.yaml',
  label: string,
): string {
  const actual = sha256(asset.bytes);
  if (!/^[0-9a-f]{64}$/.test(asset.digest)) {
    throw new GenerationError(`${label}: digest must be a lowercase SHA-256`);
  }
  if (actual !== asset.digest) {
    throw new GenerationError(
      `${label}: content digest ${actual} does not match the bound digest ${asset.digest}`,
    );
  }
  const directory = profileAssetsDir(instanceRoot, profileId);
  ensurePrivateDir(directory);
  const path = resolveWithin(directory, `${actual}${extension}`);
  if (existsSync(path)) {
    const existing = readFileSync(path);
    if (sha256(existing) !== actual) {
      throw new GenerationError(
        `${label}: managed asset ${path} is corrupt (content does not match its name); refusing to overwrite it`,
      );
    }
    return path;
  }
  writeAtomicDetailed(path, asset.bytes, { defaultMode: PRIVATE_FILE_MODE });
  return path;
}

function assertManagedRelativePath(path: string, where: string): void {
  if (path.length === 0) {
    throw new GenerationError(`${where}: provider path must not be empty`);
  }
  if (isAbsolute(path) || path.startsWith('~')) {
    throw new GenerationError(
      `${where}: provider path must be generation-relative, got ${JSON.stringify(path)}`,
    );
  }
  if (path.includes('\u0000') || path.includes('\\')) {
    throw new GenerationError(`${where}: provider path contains an invalid character`);
  }
  const parts = path.replace(/^\.\//, '').split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new GenerationError(
      `${where}: provider path must not contain empty or parent components: ${JSON.stringify(path)}`,
    );
  }
}

function resourceType(entry: JsonMap, where: string): string {
  const type = entry['type'];
  if (type === undefined) return 'http';
  if (typeof type !== 'string' || type.length === 0 || type.length > 32) {
    throw new GenerationError(`${where}.type: expected a short type string`);
  }
  return type;
}

function mapResourceSection(
  candidate: JsonMap,
  section: 'proxy-providers' | 'rule-providers',
  kind: GenerationResource['kind'],
  directory: string,
  request: BuildGenerationRequest,
): GenerationResource[] {
  const value = candidate[section];
  if (value === undefined) return [];
  if (!isMap(value)) {
    throw new GenerationError(`${section}: expected a mapping of providers`);
  }
  const names = Object.keys(value).sort();
  const resources: GenerationResource[] = [];
  names.forEach((name, index) => {
    const entry = value[name];
    if (!isMap(entry)) {
      throw new GenerationError(`${section}.${name}: expected a mapping`);
    }
    const where = `${section}.${name}`;
    const originalPath = entry['path'];
    if (originalPath === undefined) {
      throw new GenerationError(
        `${where}: a managed provider requires a path so its cache can be isolated`,
      );
    }
    if (typeof originalPath !== 'string') {
      throw new GenerationError(`${where}.path: expected a string`);
    }
    assertManagedRelativePath(originalPath, `${where}.path`);
    const type = resourceType(entry, where);
    const resourceBytes = request.resourceFiles?.[name];
    if (type === 'file' && resourceBytes === undefined) {
      throw new GenerationError(
        `${where}: local provider ${JSON.stringify(name)} requires managed resource bytes; ` +
          'refusing to activate a generation with a missing dependency',
      );
    }
    if (request.resourceFiles !== undefined && resourceBytes !== undefined) {
      const target = resolveWithin(directory, 'resources', kind, `${String(index)}.yaml`);
      writeAtomicDetailed(target, resourceBytes, { defaultMode: PRIVATE_FILE_MODE });
    }
    const managedPath = `./resources/${kind}/${String(index)}.yaml`;
    entry['path'] = managedPath;
    const url = entry['url'];
    resources.push({
      kind,
      name,
      path: managedPath,
      type,
      urlFingerprint: typeof url === 'string' ? sha256Hex(url) : null,
      bytes: resourceBytes === undefined ? null : resourceBytes.byteLength,
    });
  });
  // Final reference check: every provider path must now be managed.
  for (const name of Object.keys(value)) {
    const entry = value[name];
    if (!isMap(entry)) continue;
    const path = entry['path'];
    if (typeof path !== 'string' || !path.startsWith(`./resources/${kind}/`)) {
      throw new GenerationError(
        `${section}.${name}.path: unresolved managed reference ${JSON.stringify(path)}`,
      );
    }
  }
  return resources;
}

function countSequence(candidate: JsonMap, key: string): number {
  const value = candidate[key];
  return Array.isArray(value) ? value.length : 0;
}

function countMapping(candidate: JsonMap, key: string): number {
  const value = candidate[key];
  return isMap(value) ? Object.keys(value).length : 0;
}

/**
 * Build one immutable generation.
 *
 * Writes only private, content-addressed assets and a fresh generation
 * directory. An existing generation ID is refused; the active generation and
 * the runtime pointer are never touched.
 */
export async function buildGeneration(
  request: BuildGenerationRequest,
): Promise<BuiltGeneration> {
  assertId('profile', request.profileId, 'profileId');
  const generationId =
    request.generationId ?? newGenerationId(request.random);
  assertId('generation', generationId, 'generationId');
  if (
    !Number.isSafeInteger(request.sourceRevision) ||
    request.sourceRevision < 0
  ) {
    throw new GenerationError('sourceRevision must be a non-negative safe integer');
  }
  const controller = parseControllerEndpoint(
    request.controller.endpoint,
    'controller.endpoint',
  );
  if (
    typeof request.controller.secret !== 'string' ||
    request.controller.secret.length === 0 ||
    request.controller.secret.length > 512 ||
    /[\u0000-\u001f\u007f-\u009f]/.test(request.controller.secret)
  ) {
    throw new GenerationError(
      'controller.secret must be a non-empty string without control characters',
    );
  }

  let candidate = parseMappingText(
    decodeUtf8(Buffer.from(request.sourceText, 'utf8'), 'source'),
    'source',
  );

  if (request.plain !== null) {
    const plain = parseMappingText(
      decodeUtf8(request.plain.bytes, 'plain override'),
      'plain override',
    );
    assertManagedSettings(plain, 'plain override');
    materializeAsset(
      request.instanceRoot,
      request.profileId,
      request.plain,
      '.yaml',
      'plain override',
    );
    candidate = deepMergeMappings(candidate, plain, 'plain override');
  }

  if (request.script !== null) {
    let scriptPath: string;
    if (request.script.entryPath !== undefined) {
      const assetsDir = profileAssetsDir(request.instanceRoot, request.profileId);
      const entry = resolve(request.script.entryPath);
      if (!entry.startsWith(`${assetsDir}/`)) {
        throw new GenerationError(
          'script bundle entry must be inside the profile managed assets directory',
        );
      }
      const actualEntry = sha256(readFileSync(entry));
      if (actualEntry !== sha256(request.script.bytes)) {
        throw new GenerationError(
          'script bundle entry bytes do not match the supplied content',
        );
      }
      scriptPath = entry;
    } else {
      scriptPath = materializeAsset(
        request.instanceRoot,
        request.profileId,
        request.script,
        '.mjs',
        'script override',
      );
    }
    const scriptSettings: ScriptOverrideSettings = {
      enabled: true,
      runtime: request.script.runtime ?? 'node',
      script: scriptPath,
      timeoutMs: request.script.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxOutputBytes: request.script.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES,
    };
    const beforeScript = structuredClone(candidate);
    try {
      candidate = await applyScriptOverride(
        candidate,
        scriptSettings,
        request.instanceRoot,
        request.profileName,
        scriptHookPaths(request.instanceRoot, request.instanceRoot),
      );
      assertStageDidNotChangeManagedKeys(beforeScript, candidate, 'script override');
    } catch (error) {
      throw new GenerationError(
        `script override failed for profile ${JSON.stringify(request.profileName)}: ${messageOf(error)}`,
        { cause: error },
      );
    }
  }

  if (request.mixin !== null) {
    const mixinPath = materializeAsset(
      request.instanceRoot,
      request.profileId,
      request.mixin,
      '.yaml',
      'mixin',
    );
    const beforeMixin = structuredClone(candidate);
    try {
      candidate = applyMixin(
        candidate,
        { enabled: true, file: mixinPath },
        request.instanceRoot,
      );
      assertStageDidNotChangeManagedKeys(beforeMixin, candidate, 'mixin');
    } catch (error) {
      throw new GenerationError(
        `mixin failed for profile ${JSON.stringify(request.profileName)}: ${messageOf(error)}`,
        { cause: error },
      );
    }
  }

  assertManagedSettings(request.settings, 'personal settings');
  const beforeSettings = structuredClone(candidate);
  candidate = deepMergeMappings(candidate, request.settings, 'personal settings');
  const settingOverrides = Object.keys(request.settings).filter(
    (key) =>
      JSON.stringify(beforeSettings[key]) !== JSON.stringify(candidate[key]),
  );

  // Forced last: profile stages cannot move the control endpoint or its secret.
  const forcedKeys: string[] = [];
  if (JSON.stringify(candidate['external-controller']) !== JSON.stringify(controller.text)) {
    forcedKeys.push('external-controller');
  }
  if (candidate['secret'] !== request.controller.secret) {
    forcedKeys.push('secret');
  }
  candidate['external-controller'] = controller.text;
  candidate['secret'] = request.controller.secret;

  const directory = generationDir(request.instanceRoot, generationId);
  const manifestPath = generationManifestPath(request.instanceRoot, generationId);
  const configPath = generationConfigPath(request.instanceRoot, generationId);
  if (existsSync(directory)) {
    throw new GenerationError(
      `generation ${generationId} already exists at ${directory}; generations are immutable`,
    );
  }
  let complete = false;
  try {
    ensurePrivateDir(directory);
    ensurePrivateDir(resolveWithin(directory, 'resources'));
    ensurePrivateDir(resolveWithin(directory, 'resources', 'proxy-provider'));
    ensurePrivateDir(resolveWithin(directory, 'resources', 'rule-provider'));

    const resources = [
      ...mapResourceSection(
        candidate,
        'proxy-providers',
        'proxy-provider',
        directory,
        request,
      ),
      ...mapResourceSection(
        candidate,
        'rule-providers',
        'rule-provider',
        directory,
        request,
      ),
    ];

    const configText = serializeMihomoProfile(candidate);
    const configDigest = sha256Hex(configText);
    const configBytes = Buffer.byteLength(configText, 'utf8');
    writeAtomicDetailed(configPath, configText, {
      defaultMode: PRIVATE_FILE_MODE,
    });

  const createdAt = request.now ?? new Date().toISOString();
  const manifest: GenerationManifest = {
    schemaVersion: GENERATION_MANIFEST_SCHEMA_VERSION,
    generationId,
    profileId: request.profileId,
    profileName: request.profileName,
    sourceRevision: request.sourceRevision,
    createdAt,
    configDigest,
    configBytes,
    controller: controller.text,
    assets: {
      plain: request.plain?.digest ?? null,
      script: request.script?.digest ?? null,
      mixin: request.mixin?.digest ?? null,
    },
    resources,
    counts: {
      proxies: countSequence(candidate, 'proxies'),
      proxyGroups: countSequence(candidate, 'proxy-groups'),
      rules: countSequence(candidate, 'rules'),
      proxyProviders: countMapping(candidate, 'proxy-providers'),
      ruleProviders: countMapping(candidate, 'rule-providers'),
    },
    forcedKeys,
    settingOverrides,
    stages: [
      'source',
      ...(request.plain === null ? [] : ['plain']),
      ...(request.script === null ? [] : ['script']),
      ...(request.mixin === null ? [] : ['mixin']),
      ...(Object.keys(request.settings).length === 0 ? [] : ['settings']),
      'forced',
    ],
  };
    // The manifest is written last: its presence proves a complete generation.
    writeAtomicDetailed(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
      defaultMode: PRIVATE_FILE_MODE,
    });
    complete = true;

    return {
      generationId,
      directory,
      configPath,
      manifestPath,
      manifest,
      candidate,
      configText,
      configDigest,
    };
  } finally {
    if (!complete) {
      // A generation is either complete (manifest present) or absent. Remove
      // the partial directory so a failed preparation cannot be activated or
      // mistaken for an existing immutable generation.
      rmSync(directory, { recursive: true, force: true });
    }
  }
}

function parseAssetRefs(value: unknown, where: string): GenerationAssetRefs {
  const record = expectObject(value, where, ['plain', 'script', 'mixin']);
  const parse = (key: 'plain' | 'script' | 'mixin'): string | null => {
    if (record[key] === null) return null;
    return expectString(record[key], `${where}.${key}`, {
      pattern: /^[0-9a-f]{64}$/,
      patternHint: 'a lowercase SHA-256 digest',
    });
  };
  return { plain: parse('plain'), script: parse('script'), mixin: parse('mixin') };
}

function parseResource(value: unknown, where: string): GenerationResource {
  const record = expectObject(value, where, [
    'kind',
    'name',
    'path',
    'type',
    'urlFingerprint',
    'bytes',
  ]);
  const kind = record['kind'];
  if (kind !== 'proxy-provider' && kind !== 'rule-provider') {
    throw new JsonShapeError(`${where}.kind: expected proxy-provider | rule-provider`);
  }
  const path = expectString(record['path'], `${where}.path`);
  if (!path.startsWith(`./resources/${kind}/`)) {
    throw new JsonShapeError(`${where}.path: expected a managed ./resources path`);
  }
  return {
    kind,
    name: expectString(record['name'], `${where}.name`, { minLength: 1, maxLength: 128 }),
    path,
    type: expectString(record['type'], `${where}.type`, { minLength: 1, maxLength: 32 }),
    urlFingerprint:
      record['urlFingerprint'] === null
        ? null
        : expectString(record['urlFingerprint'], `${where}.urlFingerprint`, {
            pattern: /^[0-9a-f]{64}$/,
            patternHint: 'a lowercase SHA-256 digest',
          }),
    bytes:
      record['bytes'] === null
        ? null
        : expectInteger(record['bytes'], `${where}.bytes`, { min: 0 }),
  };
}

/** Validate an already-decoded generation manifest. */
export function parseGenerationManifest(
  value: unknown,
  where = 'manifest.json',
): GenerationManifest {
  const record = expectObject(value, where, [
    'schemaVersion',
    'generationId',
    'profileId',
    'profileName',
    'sourceRevision',
    'createdAt',
    'configDigest',
    'configBytes',
    'controller',
    'assets',
    'resources',
    'counts',
    'stages',
    'forcedKeys',
    'settingOverrides',
  ]);
  const schemaVersion = expectInteger(record['schemaVersion'], `${where}.schemaVersion`);
  if (schemaVersion !== GENERATION_MANIFEST_SCHEMA_VERSION) {
    throw new JsonShapeError(
      `${where}: unsupported generation manifest schema version ${String(schemaVersion)}`,
    );
  }
  const counts = expectObject(record['counts'], `${where}.counts`, [
    'proxies',
    'proxyGroups',
    'rules',
    'proxyProviders',
    'ruleProviders',
  ]);
  const resources = expectArray(record['resources'], `${where}.resources`).map(
    (entry, index) => parseResource(entry, `${where}.resources[${String(index)}]`),
  );
  const stages = expectArray(record['stages'], `${where}.stages`).map((entry, index) =>
    expectString(entry, `${where}.stages[${String(index)}]`, { maxLength: 32 }),
  );
  return {
    schemaVersion: GENERATION_MANIFEST_SCHEMA_VERSION,
    generationId: expectString(record['generationId'], `${where}.generationId`),
    profileId: expectString(record['profileId'], `${where}.profileId`),
    profileName: expectString(record['profileName'], `${where}.profileName`, {
      minLength: 1,
      maxLength: 128,
    }),
    sourceRevision: expectInteger(record['sourceRevision'], `${where}.sourceRevision`, {
      min: 0,
    }),
    createdAt: expectTimestamp(record['createdAt'], `${where}.createdAt`),
    configDigest: expectString(record['configDigest'], `${where}.configDigest`, {
      pattern: /^[0-9a-f]{64}$/,
      patternHint: 'a lowercase SHA-256 digest',
    }),
    configBytes: expectInteger(record['configBytes'], `${where}.configBytes`, {
      min: 1,
    }),
    controller: expectString(record['controller'], `${where}.controller`),
    assets: parseAssetRefs(record['assets'], `${where}.assets`),
    resources,
    counts: {
      proxies: expectInteger(counts['proxies'], `${where}.counts.proxies`, { min: 0 }),
      proxyGroups: expectInteger(counts['proxyGroups'], `${where}.counts.proxyGroups`, {
        min: 0,
      }),
      rules: expectInteger(counts['rules'], `${where}.counts.rules`, { min: 0 }),
      proxyProviders: expectInteger(
        counts['proxyProviders'],
        `${where}.counts.proxyProviders`,
        { min: 0 },
      ),
      ruleProviders: expectInteger(
        counts['ruleProviders'],
        `${where}.counts.ruleProviders`,
        { min: 0 },
      ),
    },
    stages,
    forcedKeys: expectArray(record['forcedKeys'], `${where}.forcedKeys`).map(
      (entry, index) =>
        expectString(entry, `${where}.forcedKeys[${String(index)}]`, {
          maxLength: 64,
        }),
    ),
    settingOverrides: expectArray(
      record['settingOverrides'],
      `${where}.settingOverrides`,
    ).map((entry, index) =>
      expectString(entry, `${where}.settingOverrides[${String(index)}]`, {
        maxLength: 64,
      }),
    ),
  };
}

/** Read a generation manifest; missing returns `undefined`. */
export function readGenerationManifest(
  instanceRoot: string,
  generationId: string,
): GenerationManifest | undefined {
  const path = generationManifestPath(instanceRoot, generationId);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new GenerationError(
      `Failed to read generation manifest ${path}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new GenerationError(
      `Corrupt generation manifest ${path}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  try {
    return parseGenerationManifest(value, path);
  } catch (error) {
    throw new GenerationError(
      `Corrupt generation manifest ${path}: ${messageOf(error)}`,
      { cause: error },
    );
  }
}

/** Re-attach to an existing complete generation without rebuilding it. */
export function loadPreparedGeneration(
  instanceRoot: string,
  generationId: string,
): BuiltGeneration {
  const manifest = verifyGeneration(instanceRoot, generationId);
  const configPath = generationConfigPath(instanceRoot, generationId);
  const configText = readFileSync(configPath, 'utf8');
  return {
    generationId,
    directory: generationDir(instanceRoot, generationId),
    configPath,
    manifestPath: generationManifestPath(instanceRoot, generationId),
    manifest,
    candidate: parseMappingText(configText, `generation ${generationId} config`),
    configText,
    configDigest: manifest.configDigest,
  };
}

/** Verify that a generation's config bytes still match its manifest. */
export function verifyGeneration(
  instanceRoot: string,
  generationId: string,
): GenerationManifest {
  const manifest = readGenerationManifest(instanceRoot, generationId);
  if (manifest === undefined) {
    throw new GenerationError(
      `generation ${generationId} has no manifest; it is incomplete`,
    );
  }
  const configPath = generationConfigPath(instanceRoot, generationId);
  let info;
  try {
    info = statSync(configPath);
  } catch (error) {
    throw new GenerationError(
      `generation ${generationId} has no config file: ${messageOf(error)}`,
      { cause: error },
    );
  }
  if (!info.isFile()) {
    throw new GenerationError(`generation ${generationId} config is not a regular file`);
  }
  const bytes = readFileSync(configPath);
  if (sha256(bytes) !== manifest.configDigest) {
    throw new GenerationError(
      `generation ${generationId} config digest does not match its manifest; ` +
        'the generation was modified after it was built',
    );
  }
  return manifest;
}
