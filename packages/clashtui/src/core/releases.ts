/**
 * Release source for manual core maintenance (task 7.4 wiring).
 *
 * `CoreMaintenance` already verifies a release; what it cannot do is find one.
 * This module turns the project's GitHub release feed into the `ReleaseInfo`
 * the maintenance class expects, and derives the checksum map from the asset
 * digests GitHub reports, so a download is verified against the same feed that
 * named it. No release signature is inferred: an asset without a digest simply
 * has no entry, and the maintenance step then refuses the install.
 */

import { CoreReleaseError, type CoreChannel, type ReleaseAsset, type ReleaseInfo } from './release.js';

/** The two HTTP reads a release source needs; injected so tests stay offline. */
export interface ReleaseHttp {
  json(url: string): Promise<unknown>;
  bytes(url: string): Promise<Uint8Array>;
}

export interface ReleaseResolution {
  readonly release: ReleaseInfo;
  /** Asset name → sha256 hex, from the release feed's own digests. */
  readonly checksums: Readonly<Record<string, string>>;
}

export interface ReleaseSource {
  /** Newest stable release, or the newest prerelease for the alpha channel. */
  resolve(channel: CoreChannel): Promise<ReleaseResolution>;
  /** Download one asset by absolute URL. */
  download(url: string): Promise<Uint8Array>;
}

export interface GithubReleaseSourceOptions {
  /** `owner/repo`; defaults to the upstream project. */
  readonly repo?: string;
  /** How many releases to scan when looking for a prerelease. */
  readonly prereleaseScan?: number;
  /** GitHub API base, so a test can point at a local server. */
  readonly apiBase?: string;
}

const DEFAULT_REPO = 'MetaCubeX/mihomo';
const DEFAULT_API = 'https://api.github.com';
const MAX_PRERELEASE_SCAN = 50;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assetsOf(value: unknown): readonly ReleaseAsset[] {
  if (!Array.isArray(value)) return [];
  const assets: ReleaseAsset[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const name = entry['name'];
    const url = entry['browser_download_url'];
    if (typeof name !== 'string' || name === '') continue;
    if (typeof url !== 'string' || url === '') continue;
    assets.push({ name, url });
  }
  return assets;
}

/** GitHub reports `sha256:<hex>` per asset; anything else is "no digest". */
function checksumsOf(value: unknown): Record<string, string> {
  const checksums: Record<string, string> = {};
  if (!Array.isArray(value)) return checksums;
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const name = entry['name'];
    const digest = entry['digest'];
    if (typeof name !== 'string' || typeof digest !== 'string') continue;
    const match = /^sha256:([0-9a-f]{64})$/i.exec(digest.trim());
    if (match === null || match[1] === undefined) continue;
    checksums[name] = match[1].toLowerCase();
  }
  return checksums;
}

function releaseOf(value: unknown): ReleaseInfo {
  if (!isRecord(value)) {
    throw new CoreReleaseError('invalid_release', 'release feed did not return an object');
  }
  const tag = value['tag_name'];
  if (typeof tag !== 'string' || tag === '') {
    throw new CoreReleaseError('invalid_release', 'release feed has no tag_name');
  }
  return {
    tag,
    prerelease: value['prerelease'] === true,
    assets: assetsOf(value['assets']),
  };
}

export function createGithubReleaseSource(
  http: ReleaseHttp,
  options: GithubReleaseSourceOptions = {},
): ReleaseSource {
  const repo = options.repo ?? DEFAULT_REPO;
  const apiBase = options.apiBase ?? DEFAULT_API;
  const scan = Math.min(
    MAX_PRERELEASE_SCAN,
    Math.max(1, options.prereleaseScan ?? 20),
  );

  const resolve = async (channel: CoreChannel): Promise<ReleaseResolution> => {
    const url =
      channel === 'alpha'
        ? `${apiBase}/repos/${repo}/releases?per_page=${String(scan)}`
        : `${apiBase}/repos/${repo}/releases/latest`;
    const payload = await http.json(url);
    let chosen: unknown = payload;
    if (channel === 'alpha') {
      if (!Array.isArray(payload)) {
        throw new CoreReleaseError(
          'invalid_release',
          'release feed did not return a list of releases',
        );
      }
      chosen = payload.find((entry) => isRecord(entry) && entry['prerelease'] === true);
      if (chosen === undefined) {
        throw new CoreReleaseError(
          'no_alpha_release',
          `no prerelease found in the newest ${String(scan)} releases of ${repo}`,
        );
      }
    }
    return {
      release: releaseOf(chosen),
      checksums: checksumsOf(isRecord(chosen) ? chosen['assets'] : undefined),
    };
  };

  return {
    resolve,
    download: (url) => http.bytes(url),
  };
}

/**
 * Production HTTP: one bounded GET each. Redirects are followed by `fetch`
 * itself; a non-200 or an oversized body is an error, never a truncated asset.
 */
export function createFetchReleaseHttp(options: {
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetchImpl?: typeof fetch;
} = {}): ReleaseHttp {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const maxBytes = options.maxBytes ?? 128 * 1024 * 1024;
  const doFetch = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'user-agent': 'clashtui-core-maintenance',
    ...(options.headers === undefined ? {} : options.headers),
  };

  const read = async (url: string): Promise<Uint8Array> => {
    const response = await doFetch(url, {
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      throw new CoreReleaseError(
        'download_failed',
        `GET ${url} answered ${String(response.status)}`,
      );
    }
    const declared = Number(response.headers.get('content-length') ?? '');
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new CoreReleaseError(
        'download_too_large',
        `GET ${url} declares ${String(declared)} bytes, over the ${String(maxBytes)} byte limit`,
      );
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) {
      throw new CoreReleaseError(
        'download_too_large',
        `GET ${url} returned ${String(bytes.byteLength)} bytes, over the ${String(maxBytes)} byte limit`,
      );
    }
    return bytes;
  };

  return {
    json: async (url) => {
      const bytes = await read(url);
      try {
        return JSON.parse(Buffer.from(bytes).toString('utf8')) as unknown;
      } catch {
        throw new CoreReleaseError('invalid_release', `GET ${url} did not return JSON`);
      }
    },
    bytes: read,
  };
}
