/**
 * Official Mihomo core asset selection and verification (task 7.3).
 *
 * Selection is platform/channel exact and never guesses an architecture. A
 * download must match a trusted checksum, stay within the compressed and
 * extracted size bounds, and prove its real version before it may replace the
 * current core.
 */

import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

export type CoreChannel = 'stable' | 'alpha';
export type CoreArch = 'amd64' | 'arm64';

export interface ReleaseAsset {
  readonly name: string;
  readonly url: string;
  readonly size?: number | null;
}

export interface ReleaseInfo {
  readonly tag: string;
  readonly prerelease: boolean;
  readonly assets: readonly ReleaseAsset[];
}

export interface CoreAssetSelection {
  readonly version: string;
  readonly channel: CoreChannel;
  readonly arch: CoreArch;
  readonly assetName: string;
  readonly assetUrl: string;
  readonly sha256: string;
}

export class CoreReleaseError extends Error {
  readonly code:
    | 'unsupported_arch'
    | 'no_linux_asset'
    | 'wrong_arch'
    | 'digest_missing'
    | 'digest_mismatch'
    | 'alpha_not_allowed'
    | 'invalid_version'
    | 'invalid_release'
    | 'no_alpha_release'
    | 'download_failed'
    | 'download_too_large'
    | 'archive_too_large'
    | 'invalid_archive'
    | 'identity_mismatch';
  constructor(code: CoreReleaseError['code'], message: string) {
    super(message);
    this.name = 'CoreReleaseError';
    this.code = code;
  }
}

const MAX_COMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_EXTRACTED_BYTES = 256 * 1024 * 1024;
const ASSET_PATTERN = /^mihomo-linux-(amd64|arm64)(?:-compatible)?-(.+)\.gz$/;

/** Map a Node/OS architecture to the official asset architecture. */
export function coreArchFor(arch: string = process.arch): CoreArch {
  switch (arch) {
    case 'x64':
    case 'amd64':
      return 'amd64';
    case 'arm64':
    case 'aarch64':
      return 'arm64';
    default:
      throw new CoreReleaseError(
        'unsupported_arch',
        `no official Mihomo Linux asset for architecture ${JSON.stringify(arch)} (amd64/arm64 only)`,
      );
  }
}

export function parseChecksums(text: string): Readonly<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    const gnu = trimmed.match(/^([0-9a-fA-F]{64})\s+[ *]?(.+)$/);
    if (gnu !== null) {
      result[gnu[2] as string] = (gnu[1] as string).toLowerCase();
      continue;
    }
    const bsd = trimmed.match(/^SHA256\s*\((.+)\)\s*=\s*([0-9a-fA-F]{64})$/i);
    if (bsd !== null) {
      result[bsd[1] as string] = (bsd[2] as string).toLowerCase();
    }
  }
  return result;
}

export function selectCoreAsset(
  release: ReleaseInfo,
  options: {
    readonly arch?: string;
    readonly channel: CoreChannel;
    readonly checksums: Readonly<Record<string, string>>;
  },
): CoreAssetSelection {
  const arch = coreArchFor(options.arch);
  const version = release.tag.replace(/^v/, '');
  if (version.length === 0 || !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/.test(version)) {
    throw new CoreReleaseError(
      'invalid_version',
      `unexpected core release tag ${JSON.stringify(release.tag)}`,
    );
  }
  const isAlpha = release.prerelease || /alpha/i.test(version);
  if (options.channel === 'stable' && isAlpha) {
    throw new CoreReleaseError(
      'alpha_not_allowed',
      `channel stable refuses alpha/prerelease tag ${JSON.stringify(release.tag)}`,
    );
  }
  const linuxAssets = release.assets.filter((asset) =>
    /^mihomo-linux-/.test(asset.name),
  );
  if (linuxAssets.length === 0) {
    throw new CoreReleaseError(
      'no_linux_asset',
      `release ${release.tag} has no Linux asset`,
    );
  }
  const matching = linuxAssets.filter((asset) => {
    const match = asset.name.match(ASSET_PATTERN);
    return match !== null && match[1] === arch;
  });
  if (matching.length === 0) {
    throw new CoreReleaseError(
      'wrong_arch',
      `release ${release.tag} has no ${arch} Linux asset (found ${linuxAssets
        .map((asset) => asset.name)
        .join(', ')})`,
    );
  }
  const assets = matching.filter((asset) => {
    const match = asset.name.match(ASSET_PATTERN);
    return match !== null && (match[2] as string).replace(/^v/, '') === version;
  });
  const asset = assets[0] ?? matching[0];
  if (asset === undefined) {
    throw new CoreReleaseError(
      'wrong_arch',
      `release ${release.tag} has no usable ${arch} Linux asset`,
    );
  }
  const sha256 = options.checksums[asset.name];
  if (sha256 === undefined) {
    throw new CoreReleaseError(
      'digest_missing',
      `no trusted SHA-256 for ${asset.name}; refusing an online replacement`,
    );
  }
  return {
    version,
    channel: options.channel,
    arch,
    assetName: asset.name,
    assetUrl: asset.url,
    sha256,
  };
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Verify and decompress one gzip stream with both size bounds enforced. */
export function extractCoreBinary(input: {
  readonly bytes: Uint8Array;
  readonly expectedSha256: string;
  readonly maxCompressedBytes?: number;
  readonly maxExtractedBytes?: number;
}): Buffer {
  const maxCompressed = input.maxCompressedBytes ?? MAX_COMPRESSED_BYTES;
  if (input.bytes.byteLength > maxCompressed) {
    throw new CoreReleaseError(
      'archive_too_large',
      `compressed core asset exceeds ${String(maxCompressed)} bytes`,
    );
  }
  const actual = sha256Hex(input.bytes);
  if (actual !== input.expectedSha256.toLowerCase()) {
    throw new CoreReleaseError(
      'digest_mismatch',
      `core asset digest ${actual} does not match the trusted ${input.expectedSha256}`,
    );
  }
  let unpacked: Buffer;
  try {
    unpacked = gunzipSync(input.bytes, {
      maxOutputLength: input.maxExtractedBytes ?? MAX_EXTRACTED_BYTES,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new CoreReleaseError(
      /output length|buffer/i.test(message)
        ? 'archive_too_large'
        : 'invalid_archive',
      `cannot decompress the core asset: ${message}`,
    );
  }
  if (unpacked.byteLength === 0) {
    throw new CoreReleaseError('invalid_archive', 'the core asset is empty');
  }
  return unpacked;
}

export interface CoreIdentity {
  readonly version: string;
  readonly alpha: boolean;
  readonly raw: string;
}

/** Parse and compare the executable's real `-v` identity. */
export async function identifyCore(input: {
  readonly runner: (
    program: string,
    args: readonly string[],
  ) => Promise<{ readonly exitCode: number | null; readonly stdout: string; readonly stderr: string }>;
  readonly binaryPath: string;
  readonly expectedVersion: string;
}): Promise<CoreIdentity> {
  const result = await input.runner(input.binaryPath, ['-v']);
  const raw = `${result.stdout}\n${result.stderr}`.trim();
  if (result.exitCode !== 0) {
    throw new CoreReleaseError(
      'identity_mismatch',
      `core binary could not report its version: ${raw.slice(0, 400)}`,
    );
  }
  const match =
    raw.match(/(?:Mihomo|mihomo|Meta)\s+(?:Meta\s+)?v?([0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?)/) ??
    raw.match(/v([0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?)/);
  if (match === null) {
    throw new CoreReleaseError(
      'identity_mismatch',
      `core binary did not report a recognizable version: ${raw.slice(0, 400)}`,
    );
  }
  const version = match[1] as string;
  const expected = input.expectedVersion.replace(/^v/, '');
  if (version !== expected) {
    throw new CoreReleaseError(
      'identity_mismatch',
      `core binary reports ${version}, expected ${expected}`,
    );
  }
  return { version, alpha: /alpha/i.test(version), raw };
}
