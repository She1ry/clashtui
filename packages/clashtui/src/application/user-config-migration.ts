/**
 * One-time, non-destructive export of an existing v2 instance into the
 * user-owned YAML. The v2 state and generations remain authoritative for
 * runtime recovery; source files are copied, never moved or removed.
 */

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

import { writeAtomicDetailed } from '../config/atomic.js';
import {
  PRIVATE_DIR_MODE,
  PRIVATE_FILE_MODE,
  instancePaths,
  profileAssetsDir,
  readInstance,
  resolveWithin,
} from '../config/instance.js';
import { sha256Hex } from './generation.js';
import {
  readSourceRecord,
  sourceFingerprint,
  type SourceRevisionRecord,
} from './profiles.js';
import { OverrideService, type OverrideAssetRecord } from './overrides.js';
import { readStateV2, type ProfileRecordV2 } from '../config/state-v2.js';
import {
  assertPrivateUserConfigDir,
  assertPrivateUserConfigFile,
  ensurePrivateUserConfigDir,
  ensureUserConfigFile,
  parseUserConfig,
  readUserConfigFile,
  resolveUserConfigPath,
  writeUserConfigFile,
  type UserConfig,
  type UserConfigFileOptions,
} from '../config/user-config.js';

export class UserConfigMigrationError extends Error {
  readonly code: 'legacy_data_invalid' | 'destination_conflict';

  constructor(
    code: UserConfigMigrationError['code'],
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
    this.name = 'UserConfigMigrationError';
    this.code = code;
  }
}

export interface UserConfigMigrationResult {
  readonly created: boolean;
  readonly config: UserConfig;
  readonly digest: string;
  readonly migratedProfiles: number;
  readonly copiedScripts: readonly string[];
}

interface PlannedFile {
  readonly destination: string;
  readonly bytes: Buffer;
}

interface PlannedScript {
  readonly profileId: string;
  readonly entry: PlannedFile;
  readonly resources: readonly PlannedFile[];
  readonly resourceDir: string;
}

const RELATIVE_IMPORT = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.[^'"]+)\2/g;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function scriptAssetId(profile: ProfileRecordV2): string | null {
  return profile.override.scriptAssetId ??
    (profile.override.kind === 'script' ? profile.override.assetId : null);
}

function relativeAssetPath(entryName: string, specifier: string): string {
  const parts = entryName.includes('/')
    ? entryName.slice(0, entryName.lastIndexOf('/')).split('/').filter(Boolean)
    : [];
  for (const part of specifier.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.length === 0) {
        throw new UserConfigMigrationError(
          'legacy_data_invalid',
          'an enabled script has a relative import that escapes its managed bundle',
        );
      }
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  if (parts.length === 0) {
    throw new UserConfigMigrationError(
      'legacy_data_invalid',
      'an enabled script contains an empty relative import path',
    );
  }
  return parts.join('/');
}

function conventionalResourceDir(configPath: string, profileId: string): string {
  return join(dirname(configPath), `.${profileId}.scripts`);
}

function prepareScript(
  instanceRoot: string,
  configPath: string,
  profile: ProfileRecordV2,
  assetRecord: OverrideAssetRecord,
): PlannedScript {
  const profileId = profile.profileId;
  const assetId = scriptAssetId(profile);
  if (assetId === null || !/^[a-f0-9]{64}$/.test(assetId)) {
    throw new UserConfigMigrationError(
      'legacy_data_invalid',
      `profile ${profileId} has an invalid enabled script reference`,
    );
  }
  if (
    assetRecord.kind !== 'script' ||
    assetRecord.assetId !== assetId ||
    typeof assetRecord.entryName !== 'string' ||
    !Array.isArray(assetRecord.files)
  ) {
    throw new UserConfigMigrationError(
      'legacy_data_invalid',
      `profile ${profileId} has an invalid enabled script asset`,
    );
  }

  const bundleRoot = resolveWithin(
    profileAssetsDir(instanceRoot, profileId),
    'scripts',
    assetId,
  );
  const seen = new Set<string>();
  const bundleFiles: Array<{ readonly relative: string; readonly bytes: Buffer; readonly digest: string }> = [];
  let totalBytes = 0;
  for (const raw of assetRecord.files as readonly unknown[]) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new UserConfigMigrationError('legacy_data_invalid', `script asset for ${profileId} has an invalid file record`);
    }
    const file = raw as { path?: unknown; digest?: unknown; bytes?: unknown };
    if (
      typeof file.path !== 'string' ||
      typeof file.digest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(file.digest) ||
      typeof file.bytes !== 'number' ||
      !Number.isSafeInteger(file.bytes) ||
      file.bytes < 0
    ) {
      throw new UserConfigMigrationError('legacy_data_invalid', `script asset for ${profileId} has an invalid file record`);
    }
    if (seen.has(file.path)) {
      throw new UserConfigMigrationError('legacy_data_invalid', `script asset for ${profileId} contains a duplicate path`);
    }
    seen.add(file.path);
    let sourcePath: string;
    try {
      sourcePath = resolveWithin(bundleRoot, ...file.path.split('/'));
      assertPrivateUserConfigFile(sourcePath);
    } catch (error) {
      throw new UserConfigMigrationError(
        'legacy_data_invalid',
        `script asset file for ${profileId} is not private or has an invalid path: ${messageOf(error)}`,
        { cause: error },
      );
    }
    const bytes = readFileSync(sourcePath);
    if (bytes.byteLength !== file.bytes || sha256Hex(bytes) !== file.digest) {
      throw new UserConfigMigrationError(
        'legacy_data_invalid',
        `script asset file for ${profileId} does not match its stored digest`,
      );
    }
    totalBytes += bytes.byteLength;
    if (totalBytes > 16 * 1024 * 1024) {
      throw new UserConfigMigrationError(
        'legacy_data_invalid',
        `script asset for ${profileId} exceeds the supported size`,
      );
    }
    bundleFiles.push({ relative: file.path, bytes, digest: file.digest });
  }

  const entry = bundleFiles.find((file) => file.relative === assetRecord.entryName);
  if (entry === undefined || entry.digest !== assetRecord.entryDigest) {
    throw new UserConfigMigrationError(
      'legacy_data_invalid',
      `enabled script entry for ${profileId} is missing or corrupt`,
    );
  }
  const resourceDir = conventionalResourceDir(configPath, profileId);
  const rewrittenEntry = entry.bytes.toString('utf8').replace(
    RELATIVE_IMPORT,
    (full, prefix: string, quote: string, specifier: string) => {
      const target = relativeAssetPath(assetRecord.entryName as string, specifier);
      const resource = bundleFiles.find((file) => file.relative === target);
      if (resource === undefined) {
        throw new UserConfigMigrationError(
          'legacy_data_invalid',
          `enabled script for ${profileId} references a missing relative resource`,
        );
      }
      return `${prefix}${quote}./.${profileId}.scripts/${target}${quote}`;
    },
  );
  const entryPath = join(dirname(configPath), `${profileId}.js`);
  const resources = bundleFiles
    .filter((file) => file.relative !== assetRecord.entryName)
    .map((file) => ({
      destination: resolveWithin(resourceDir, ...file.relative.split('/')),
      bytes: file.bytes,
    }));
  return {
    profileId,
    entry: { destination: entryPath, bytes: Buffer.from(rewrittenEntry, 'utf8') },
    resources,
    resourceDir,
  };
}

function privateFileMatches(path: string, bytes: Uint8Array): boolean {
  try {
    assertPrivateUserConfigFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    // assertPrivateUserConfigFile wraps ENOENT in UserConfigError; use lstat to
    // distinguish absence from an unsafe or unreadable existing destination.
    try {
      lstatSync(path);
    } catch (statError) {
      if ((statError as NodeJS.ErrnoException).code === 'ENOENT') return false;
    }
    throw error;
  }
  return readFileSync(path).equals(Buffer.from(bytes));
}

function preflightScript(script: PlannedScript): void {
  if (existsSync(script.resourceDir)) {
    assertPrivateUserConfigDir(script.resourceDir);
  }
  for (const file of [script.entry, ...script.resources]) {
    let exists = false;
    try {
      lstatSync(file.destination);
      exists = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (exists && !privateFileMatches(file.destination, file.bytes)) {
      throw new UserConfigMigrationError(
        'destination_conflict',
        `cannot export an enabled script for ${script.profileId}: ${file.destination} already contains different or non-private data`,
      );
    }
  }
}

function writePlannedScript(script: PlannedScript): void {
  if (script.resources.length > 0) {
    ensurePrivateUserConfigDir(script.resourceDir);
    for (const resource of script.resources) {
      const parent = dirname(resource.destination);
      mkdirSync(parent, { recursive: true, mode: PRIVATE_DIR_MODE });
      assertPrivateUserConfigDir(parent);
      writePlannedFile(script.profileId, resource);
    }
  }
  writePlannedFile(script.profileId, script.entry);
}

function writePlannedFile(profileId: string, file: PlannedFile): void {
  try {
    lstatSync(file.destination);
    if (!privateFileMatches(file.destination, file.bytes)) {
      throw new UserConfigMigrationError(
        'destination_conflict',
        `cannot export an enabled script for ${profileId}: ${file.destination} already contains different or non-private data`,
      );
    }
  } catch (error) {
    if (error instanceof UserConfigMigrationError) throw error;
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    writeAtomicDetailed(file.destination, file.bytes, {
      mode: PRIVATE_FILE_MODE,
      noReplace: true,
      rejectSymlink: true,
    });
  }
}

function migrateProfileSettings(profile: ProfileRecordV2): UserConfig['profiles'][number]['settings'] {
  try {
    return parseUserConfig({
      schemaVersion: 1,
      activeProfileId: null,
      network: {
        ports: { mixed: null, http: null, socks: null, redir: null, tproxy: null },
        tun: { enabled: false },
      },
      profiles: [{
        profileId: profile.profileId,
        name: profile.name,
        source: { kind: 'file', path: '/placeholder' },
        schedule: { enabled: false, intervalSeconds: null },
        settings: profile.settings,
        selections: {},
      }],
      ui: { language: 'zh' },
    }).profiles[0]!.settings;
  } catch (error) {
    throw new UserConfigMigrationError(
      'legacy_data_invalid',
      `profile ${profile.profileId} has personal settings outside the supported YAML whitelist: ${messageOf(error)}`,
      { cause: error },
    );
  }
}

/**
 * Export an existing v2 instance only when the YAML is absent. If no v2 state
 * exists, create the documented default file. Existing YAML is always parsed
 * and returned as the desired source; it is never replaced by the instance.
 */
export function migrateInstanceUserConfig(
  instanceRoot: string,
  configPath = resolveUserConfigPath(),
  options: UserConfigFileOptions = {},
): UserConfigMigrationResult {
  const directory = dirname(configPath);
  try {
    mkdirSync(directory, { recursive: true, mode: PRIVATE_DIR_MODE });
  } catch (error) {
    throw new UserConfigMigrationError('legacy_data_invalid', `cannot prepare private config directory: ${messageOf(error)}`, { cause: error });
  }
  assertPrivateUserConfigDir(directory, options);

  let configExists = false;
  try {
    lstatSync(configPath);
    configExists = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (configExists) {
    const existing = readUserConfigFile(configPath, options);
    return {
      created: false,
      config: existing.config,
      digest: existing.digest,
      migratedProfiles: 0,
      copiedScripts: [],
    };
  }

  const paths = instancePaths(instanceRoot);
  const state = readStateV2(paths.currentStateFile);
  if (state === undefined) {
    const result = ensureUserConfigFile(configPath, options);
    return {
      created: true,
      config: result.config,
      digest: result.digest,
      migratedProfiles: 0,
      copiedScripts: [],
    };
  }
  const instance = readInstance(paths.instanceFile);
  if (instance === undefined) {
    throw new UserConfigMigrationError(
      'legacy_data_invalid',
      'cannot export the v2 state because instance.json is missing; source data was preserved',
    );
  }

  const overrideService = new OverrideService(instanceRoot);
  const profiles: UserConfig['profiles'][number][] = [];
  const scripts: PlannedScript[] = [];
  for (const profile of Object.values(state.profiles)) {
    let source: SourceRevisionRecord;
    try {
      source = readSourceRecord(instanceRoot, profile.profileId, profile.sourceRevision);
    } catch (error) {
      throw new UserConfigMigrationError(
        'legacy_data_invalid',
        `cannot export source for profile ${profile.profileId}; source data was preserved: ${messageOf(error)}`,
        { cause: error },
      );
    }
    if (
      source.kind !== profile.source.kind ||
      sourceFingerprint(source.location) !== profile.source.fingerprint
    ) {
      throw new UserConfigMigrationError(
        'legacy_data_invalid',
        `source identity for profile ${profile.profileId} does not match state; source data was preserved`,
      );
    }
    const sourceInput = source.kind === 'url'
      ? { kind: 'url' as const, url: source.location }
      : { kind: 'file' as const, path: source.location };
    profiles.push({
      profileId: profile.profileId,
      name: profile.name,
      source: sourceInput,
      schedule: {
        enabled: profile.schedule.enabled,
        intervalSeconds: profile.schedule.intervalSeconds,
      },
      settings: migrateProfileSettings(profile),
      selections: profile.selections,
    });

    const scriptId = scriptAssetId(profile);
    if (scriptId !== null) {
      try {
        const { record } = overrideService.readAsset(profile.profileId, scriptId);
        scripts.push(prepareScript(instanceRoot, configPath, profile, record));
      } catch (error) {
        throw new UserConfigMigrationError(
          'legacy_data_invalid',
          `cannot export the enabled script for profile ${profile.profileId}; managed assets were preserved: ${messageOf(error)}`,
          { cause: error },
        );
      }
    }
  }

  const active = state.activeProfileId === null
    ? undefined
    : state.profiles[state.activeProfileId];
  const activeTun = active?.settings['tun'];
  const activeTunEnabled =
    typeof activeTun === 'object' && activeTun !== null && !Array.isArray(activeTun)
      ? (activeTun as Record<string, unknown>)['enable'] === true
      : false;
  const config = parseUserConfig({
    schemaVersion: 1,
    activeProfileId: state.activeProfileId,
    network: {
      ports: {
        mixed: instance.endpoints.mixedPort,
        http: null,
        socks: null,
        redir: null,
        tproxy: null,
      },
      tun: { enabled: activeTunEnabled },
    },
    profiles,
    ui: { language: 'zh' },
  });

  // Validate every destination before creating any sibling files. Different
  // pre-existing user content is a conflict, never something migration wins.
  for (const script of scripts) preflightScript(script);
  for (const script of scripts) writePlannedScript(script);

  try {
    const written = writeUserConfigFile(configPath, config, options);
    return {
      created: true,
      config,
      digest: written.digest,
      migratedProfiles: profiles.length,
      copiedScripts: scripts.map((script) => script.profileId),
    };
  } catch (error) {
    // A parallel first-start process or a user's editor may have created YAML
    // after our initial absence check. It owns the winner; validate and keep it.
    try {
      const existing = readUserConfigFile(configPath, options);
      return {
        created: false,
        config: existing.config,
        digest: existing.digest,
        migratedProfiles: 0,
        copiedScripts: [],
      };
    } catch {
      throw new UserConfigMigrationError(
        'destination_conflict',
        `could not create ${configPath}; existing instance and source data were preserved: ${messageOf(error)}`,
        { cause: error },
      );
    }
  }
}
