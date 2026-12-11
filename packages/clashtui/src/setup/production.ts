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

export interface ProductionCoreSourceOptions {
  /** Defaults to the running interpreter's architecture. */
  readonly arch?: string;
  /** `owner/repo`; defaults to the upstream Mihomo project. */
  readonly repo?: string;
  /** GitHub API base, so a test can point at a local server. */
  readonly apiBase?: string;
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
  const releases = createGithubReleaseSource(createFetchReleaseHttp(), {
    ...(options.repo === undefined ? {} : { repo: options.repo }),
    ...(options.apiBase === undefined ? {} : { apiBase: options.apiBase }),
  });
  return async () => {
    const resolved = await releases.resolve(channel);
    return {
      release: resolved.release,
      checksums: resolved.checksums,
      download: (url) => releases.download(url),
      arch: options.arch ?? process.arch,
    };
  };
}
