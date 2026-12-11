/**
 * Production assembly for first-run setup.
 *
 * `docs/PITFALLS.md` opens with "an optional dependency that nothing wires
 * fails silently": the wizard takes `coreSource` as a parameter so tests can
 * replace it, which is exactly the shape that let the shipped entry path forget
 * it — a fresh machine then had no release to install and setup stopped before
 * creating anything. This module is the only place that builds the real source,
 * and `test/setup-production-core-source.test.mjs` drives it against a loopback
 * release feed instead of asserting the property exists.
 */

import type { CoreChannel } from '../core/release.js';
import { createFetchReleaseHttp, createGithubReleaseSource } from '../core/releases.js';
import type { CoreInstallSource } from './coordinator.js';

export const GITHUB_MIRROR_BASE_ENV = 'CLASHTUI_GITHUB_MIRROR_BASE';

export interface ProductionCoreSourceOptions {
  /** Defaults to the running interpreter's architecture. */
  readonly arch?: string;
  /** `owner/repo`; defaults to the upstream Mihomo project. */
  readonly repo?: string;
  /** GitHub API base, so a test can point at a local server. */
  readonly apiBase?: string;
  /** GitHub reverse-proxy base; defaults to the process environment. */
  readonly mirrorBase?: string;
  /** Environment source; defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** Read and normalize an optional GitHub reverse-proxy base. */
export function githubMirrorBaseFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const configured = env[GITHUB_MIRROR_BASE_ENV]?.trim();
  if (configured === undefined || configured === '') return undefined;

  let parsed: URL;
  try {
    parsed = new URL(configured);
  } catch {
    throw new Error(`${GITHUB_MIRROR_BASE_ENV} must be an absolute HTTPS URL`);
  }
  const loopbackHttp =
    parsed.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname.toLowerCase());
  if (
    (parsed.protocol !== 'https:' && !loopbackHttp) ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    throw new Error(
      `${GITHUB_MIRROR_BASE_ENV} must use HTTPS and omit credentials, query and fragment`,
    );
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
}

function throughGithubMirror(mirrorBase: string, url: string): string {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') {
    return url;
  }
  return `${mirrorBase}/${url}`;
}

/**
 * Resolve the newest release for `channel` from the project's GitHub feed.
 *
 * No service control is attached: at first run there is no core unit to
 * restart, and the coordinator starts the core when it registers that unit.
 */
export function createProductionCoreSource(
  channel: CoreChannel = 'stable',
  options: ProductionCoreSourceOptions = {},
): () => Promise<CoreInstallSource> {
  return async () => {
    const mirrorBase = options.mirrorBase ?? githubMirrorBaseFromEnv(options.env ?? process.env);
    const apiBase = options.apiBase ?? (mirrorBase === undefined
      ? undefined
      : `${mirrorBase}/https://api.github.com`);
    const releases = createGithubReleaseSource(createFetchReleaseHttp(), {
      ...(options.repo === undefined ? {} : { repo: options.repo }),
      ...(apiBase === undefined ? {} : { apiBase }),
    });
    const resolved = await releases.resolve(channel);
    return {
      release: resolved.release,
      checksums: resolved.checksums,
      download: (url) => releases.download(
        mirrorBase === undefined ? url : throughGithubMirror(mirrorBase, url),
      ),
      arch: options.arch ?? process.arch,
    };
  };
}
