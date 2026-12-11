/**
 * Capability gate for the startup exit check
 * (`optimize-tui-daily-experience`, tasks 2.4 and 2.5).
 *
 * A daemon that predates `exit-ip.fresh.v1` still answers `/v1/app/ip`, but it
 * answers from cache and cannot promise a new measurement. The UI therefore has
 * to decide *before* calling: with the capability it may show “本次启动检测”,
 * without it the honest answer is “未检测 · 后台需要升级”, never a cached value
 * presented as this run's result.
 *
 * The decision lives in one pure function so the production entry, the tests and
 * the preview fixtures cannot disagree about it.
 */

export const EXIT_FRESH_CAPABILITY = 'exit-ip.fresh.v1';

/** `unsupported` is a fact about the daemon, not an error to hide. */
export type ExitFreshSupport = 'fresh' | 'unsupported';

export function exitFreshSupport(
  capabilities: readonly string[] | null | undefined,
): ExitFreshSupport {
  if (capabilities === null || capabilities === undefined) return 'unsupported';
  return capabilities.includes(EXIT_FRESH_CAPABILITY) ? 'fresh' : 'unsupported';
}

/** The query the startup check adds when, and only when, it may force a run. */
export function exitFreshQuery(support: ExitFreshSupport): { readonly fresh: '1' } | null {
  return support === 'fresh' ? { fresh: '1' } : null;
}

/**
 * Path + query for the startup check. Kept here so neither the caller nor a
 * test can accidentally send `fresh=1` to a daemon that did not advertise it.
 */
export function exitCheckPath(support: ExitFreshSupport): string {
  const query = exitFreshQuery(support);
  return query === null ? '/v1/app/ip' : `/v1/app/ip?fresh=${query.fresh}`;
}
