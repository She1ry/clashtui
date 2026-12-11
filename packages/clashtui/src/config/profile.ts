/**
 * Local profile content and candidate assembly.
 *
 * Mihomo-only profile reading and candidate assembly. Network refresh (URL
 * downloads, no-provider inlining, provider caches) is supplied by callers via
 * `transform`; this module never performs I/O beyond reading the managed
 * profile file.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDocument, stringify } from 'yaml';
import { isMap, type JsonMap } from './json.js';
import type { ConfigPaths } from './paths.js';

/** The only core this product runs; the legacy sing-box branch is retired. */
/**
 * True when a document is a sing-box configuration rather than a Mihomo one.
 *
 * sing-box describes its listeners and egress in `inbounds`/`outbounds`, which
 * Mihomo has never used; the extra absence check keeps a Mihomo subscription
 * that merely carries those keys from being refused. This is the only sing-box
 * input the product rejects on purpose — see spec mihomo-only-maintenance,
 * "Unsupported core input".
 */
export function isSingBoxDocument(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const document = value as Record<string, unknown>;
  const singBoxPair = Array.isArray(document['inbounds']) && Array.isArray(document['outbounds']);
  if (!singBoxPair) return false;
  return ['proxies', 'proxy-groups', 'proxy-providers', 'traffic-interval'].every(
    (key) => document[key] === undefined,
  );
}

/** The refusal text a user sees; one definition so CLI and daemon agree. */
export const SING_BOX_REFUSAL =
  'sing-box configuration is not supported: this release runs Mihomo only. '
  + 'The input was refused as offered — nothing was converted, no legacy record was read, '
  + 'and no empty configuration was used.';
export type CoreType = 'mihomo';

/** A profile's source kind. */
export type ProfileType =
  | { readonly kind: 'file' }
  | { readonly kind: 'url'; readonly url: string }
  | { readonly kind: 'template'; readonly template: string };

/** Profile read/parse/merge failure. */
export class ProfileError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ProfileError';
  }
}

/** Minimal profile reference needed for content resolution. */
export interface ProfileRef {
  readonly name: string;
  readonly dtype: ProfileType;
  /** Owning core; defaults to mihomo like the Rust `Profile` record. */
  readonly core?: CoreType;
}

/** Resolve the managed profile file (`profiles/<name>.yaml|json`). */
export function profileContentPath(
  paths: ConfigPaths,
  profile: ProfileRef,
): string {
  return join(paths.mihomoProfiles, `${profile.name}.yaml`);
}

/** Result of reading a managed profile file. */
export interface LocalProfileContent {
  readonly path: string;
  readonly exists: boolean;
  readonly content: unknown;
}

/**
 * Read a profile file without creating anything.
 *
 * A missing file is not an error here (the Rust `sync_from_disk` leaves the
 * content empty); candidate builders turn it into the user-facing error.
 */
export function readProfileContent(
  paths: ConfigPaths,
  profile: ProfileRef,
): LocalProfileContent {
  const path = profileContentPath(paths, profile);
  if (!existsSync(path)) {
    return { path, exists: false, content: undefined };
  }

  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new ProfileError(`Failed to read profile ${path}: ${messageOf(error)}`, {
      cause: error,
    });
  }

  const document = parseDocument(text);
  if (document.errors.length > 0) {
    throw new ProfileError(
      `Failed to parse profile ${path}: ${document.errors[0]?.message ?? 'invalid YAML'}`,
    );
  }
  const content = document.toJS({ mapAsMap: false });
  if (!isMap(content)) {
    throw new ProfileError(
      `Failed to parse profile ${path}: expected a mapping`,
    );
  }
  return { path, exists: true, content };
}

/** Input for `buildMihomoCandidate`. */
export interface MihomoCandidateInput {
  readonly paths: ConfigPaths;
  readonly profile: ProfileRef;
  /** Parsed `core_override_config.yaml` (top-level replacement). */
  readonly override: unknown;
  /**
   * Optional pre-merge rewrite (no-provider inlining / provider refresh).
   * Runs before the override merge, like `build_candidate`.
   */
  readonly transform?:
    | ((content: JsonMap) => JsonMap | Promise<JsonMap>)
    | undefined;
}

/**
 * Build the final Mihomo candidate without touching the live config.
 *
 * Mirrors `build_candidate`: missing profile is an error, `clashtui` metadata
 * is stripped, and the core override replaces top-level keys.
 */
export async function buildMihomoCandidate(
  input: MihomoCandidateInput,
): Promise<JsonMap> {
  const local = readProfileContent(input.paths, input.profile);
  if (!local.exists || local.content === undefined) {
    throw new ProfileError(
      `Profile ${input.profile.name} is empty or not yet downloaded. Run update first.`,
    );
  }
  if (!isMap(local.content)) {
    throw new ProfileError(
      `Failed to parse profile ${local.path}: expected a mapping`,
    );
  }

  let content = local.content;
  if (input.transform !== undefined) {
    content = await input.transform(content);
  }

  if (isMap(input.override)) {
    for (const [key, value] of Object.entries(input.override)) {
      content[key] = value;
    }
  }

  delete content['clashtui'];
  return content;
}

/** serde_yml-compatible YAML output for generated Mihomo profiles. */
export function serializeMihomoProfile(content: unknown): string {
  return stringify(content, { lineWidth: 0 });
}

/** Extract the host from a subscription URL (`extract_domain`). */
export function extractDomain(url: string): string | undefined {
  const marker = url.indexOf('://');
  if (marker === -1) return undefined;
  let rest = url.slice(marker + 3);
  const at = rest.indexOf('@');
  if (at !== -1) {
    const slash = rest.indexOf('/');
    if (slash === -1 || at < slash) {
      rest = rest.slice(at + 1);
    }
  }
  const path = rest.indexOf('/');
  return path === -1 ? rest : rest.slice(0, path);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
