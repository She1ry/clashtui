/**
 * Subscription transport selection (design §6, task 5.2).
 *
 * `direct` and `proxy` are explicit. `auto` tries direct first and falls back
 * to the configured proxy only for network/timeout failures: an HTTP status,
 * redirect, size or content error is evidence about the source, so retrying it
 * through another path would hide the real failure.
 */

import {
  SubscriptionError,
  fetchSubscriptionDetailed,
  type SubscriptionMetadata,
} from '../controller/subscription.js';

export type DownloadMode = 'direct' | 'proxy' | 'auto';

export interface DownloadRequest {
  readonly url: string;
  readonly mode: DownloadMode;
  readonly proxyAddr?: string;
  readonly timeoutMs?: number;
  /** Upper bound for the whole download, including a fallback attempt. */
  readonly deadlineMs?: number;
  readonly userAgent?: string;
  readonly maxBytes?: number;
}

export interface DownloadAttempt {
  readonly transport: 'direct' | 'proxy';
  readonly kind: string | null;
  readonly timeoutMs: number;
}

export interface DownloadOutcome {
  readonly body: Buffer;
  readonly metadata: SubscriptionMetadata;
  readonly transport: 'direct' | 'proxy';
  readonly fallback: boolean;
  readonly attempts: readonly DownloadAttempt[];
}

export class DownloadError extends Error {
  readonly kind: string;
  readonly attempts: readonly DownloadAttempt[];
  constructor(
    message: string,
    kind: string,
    attempts: readonly DownloadAttempt[],
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'DownloadError';
    this.kind = kind;
    this.attempts = attempts;
  }
}

export interface DownloadDeps {
  readonly fetchDetailed?: typeof fetchSubscriptionDetailed;
  readonly now?: () => number;
}

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_DEADLINE_MS = 30_000;
const FALLBACK_KINDS = new Set(['network', 'timeout']);

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function kindOf(error: unknown): string {
  return error instanceof SubscriptionError ? error.kind : 'network';
}

export async function downloadSubscription(
  request: DownloadRequest,
  deps: DownloadDeps = {},
): Promise<DownloadOutcome> {
  if (request.mode === 'proxy' && !request.proxyAddr) {
    throw new DownloadError(
      'a proxy transport was requested but no proxy address is configured',
      'proxy_missing',
      [],
    );
  }
  const fetchDetailed = deps.fetchDetailed ?? fetchSubscriptionDetailed;
  const now = deps.now ?? Date.now;
  const deadline = now() + (request.deadlineMs ?? DEFAULT_DEADLINE_MS);
  const attempts: DownloadAttempt[] = [];
  const budget = (): number => {
    const remaining = deadline - now();
    if (remaining <= 0) {
      throw new DownloadError(
        'subscription download exceeded its overall deadline',
        'timeout',
        attempts,
      );
    }
    return Math.min(request.timeoutMs ?? DEFAULT_TIMEOUT_MS, remaining);
  };
  const attempt = async (
    transport: 'direct' | 'proxy',
  ): Promise<{ body: Buffer; metadata: SubscriptionMetadata }> => {
    const timeoutMs = budget();
    try {
      const result = await fetchDetailed({
        url: request.url,
        timeoutMs,
        ...(transport === 'proxy'
          ? { withProxy: true, proxyAddr: request.proxyAddr as string }
          : {}),
        ...(request.userAgent === undefined
          ? {}
          : { userAgent: request.userAgent }),
        ...(request.maxBytes === undefined ? {} : { maxBytes: request.maxBytes }),
      });
      attempts.push({ transport, kind: null, timeoutMs });
      return result;
    } catch (error) {
      attempts.push({ transport, kind: kindOf(error), timeoutMs });
      throw error;
    }
  };

  if (request.mode === 'direct' || request.mode === 'auto') {
    try {
      const result = await attempt('direct');
      return {
        ...result,
        transport: 'direct',
        fallback: false,
        attempts,
      };
    } catch (error) {
      const kind = kindOf(error);
      if (request.mode === 'direct' || !FALLBACK_KINDS.has(kind)) {
        throw new DownloadError(
          `direct subscription download failed: ${messageOf(error)}`,
          kind,
          attempts,
          { cause: error },
        );
      }
      if (!request.proxyAddr) {
        throw new DownloadError(
          `direct subscription download failed and no proxy is configured: ${messageOf(error)}`,
          kind,
          attempts,
          { cause: error },
        );
      }
      try {
        const result = await attempt('proxy');
        return {
          ...result,
          transport: 'proxy',
          fallback: true,
          attempts,
        };
      } catch (proxyError) {
        throw new DownloadError(
          `direct subscription download failed (${kind}); proxy fallback failed: ${messageOf(proxyError)}`,
          kindOf(proxyError),
          attempts,
          { cause: proxyError },
        );
      }
    }
  }

  try {
    const result = await attempt('proxy');
    return {
      ...result,
      transport: 'proxy',
      fallback: false,
      attempts,
    };
  } catch (error) {
    throw new DownloadError(
      `proxy subscription download failed: ${messageOf(error)}`,
      kindOf(error),
      attempts,
      { cause: error },
    );
  }
}
