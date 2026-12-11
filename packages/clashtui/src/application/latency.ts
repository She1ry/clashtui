/**
 * Background latency tests (design §6.1).
 *
 * Tests are bounded, cancellable and keyed by provider + node name so two
 * providers with the same node name never share a result. A timeout is
 * reported as `timeout` with `delayMs: null`, never as zero latency, and a test
 * never selects a node.
 */

import { randomBytes } from 'node:crypto';

export type LatencyStatus = 'ok' | 'timeout' | 'error' | 'cancelled';

export interface LatencyTarget {
  /** Stable identity: `<provider>/<node>` or `inline/<node>`. */
  readonly key: string;
  readonly name: string;
  readonly provider: string | null;
}

export interface LatencyMeasurement {
  readonly target: LatencyTarget;
  readonly status: LatencyStatus;
  readonly delayMs: number | null;
  readonly error: string | null;
}

export interface LatencyRequest {
  readonly profileId: string;
  readonly generationId?: string | null;
  readonly targets: readonly LatencyTarget[];
  readonly concurrency?: number;
  readonly timeoutMs?: number;
  readonly deadlineMs?: number;
  readonly signal?: AbortSignal;
}

export interface LatencyReport {
  readonly id: string;
  readonly profileId: string;
  readonly generationId: string | null;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly measurements: readonly LatencyMeasurement[];
  readonly complete: boolean;
}

export interface LatencyDeps {
  readonly client: {
    testProxyDelay(name: string, timeoutMs?: number): Promise<number | undefined>;
  };
  readonly now?: () => Date;
  readonly random?: () => string;
}

export class LatencyTest {
  readonly id: string;
  readonly completion: Promise<LatencyReport>;
  private reportValue: LatencyReport | null = null;
  private cancelValue: (() => void) | null = null;

  constructor(
    id: string,
    completion: Promise<LatencyReport>,
    cancel: () => void,
  ) {
    this.id = id;
    this.completion = completion;
    this.cancelValue = cancel;
    void completion.then((report) => {
      this.reportValue = report;
    });
  }

  get report(): LatencyReport | null {
    return this.reportValue;
  }

  cancel(): void {
    this.cancelValue?.();
  }
}

const DEFAULT_CONCURRENCY = 8;
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_DEADLINE_MS = 30_000;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isTimeoutError(error: unknown): boolean {
  return /timed?\s*out|timeout/i.test(messageOf(error));
}

/**
 * Attach provider labels to controller proxies and deduplicate by stable key.
 * Provider caches can expose the same node name; keys stay distinct.
 */
export function collectLatencyTargets(
  proxies: Readonly<Record<string, unknown>>,
  providers?: Readonly<Record<string, unknown>>,
): readonly LatencyTarget[] {
  const targets = new Map<string, LatencyTarget>();
  const providerRecord = providers?.['providers'];
  const claimed = new Set<string>();
  if (typeof providerRecord === 'object' && providerRecord !== null) {
    for (const [provider, entry] of Object.entries(
      providerRecord as Record<string, unknown>,
    )) {
      if (typeof entry !== 'object' || entry === null) continue;
      const list = (entry as Record<string, unknown>)['proxies'];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const name =
          typeof item === 'string'
            ? item
            : typeof item === 'object' && item !== null
              ? (item as Record<string, unknown>)['name']
              : undefined;
        if (typeof name !== 'string' || name.length === 0) continue;
        claimed.add(name);
        const key = `${provider}/${name}`;
        targets.set(key, { key, name, provider });
      }
    }
  }
  for (const name of Object.keys(proxies)) {
    if (claimed.has(name)) continue;
    const key = `inline/${name}`;
    targets.set(key, { key, name, provider: null });
  }
  return [...targets.values()].sort((left, right) =>
    left.key.localeCompare(right.key),
  );
}

export class LatencyService {
  private readonly deps: LatencyDeps;

  constructor(deps: LatencyDeps) {
    this.deps = deps;
  }

  start(request: LatencyRequest): LatencyTest {
    const id = `lat_${(this.deps.random ?? (() => randomBytes(12).toString('hex')))()}`;
    const now = this.deps.now ?? (() => new Date());
    const startedAt = now().toISOString();
    const measurements: LatencyMeasurement[] = new Array(request.targets.length);
    const concurrency = Math.max(
      1,
      Math.min(32, request.concurrency ?? DEFAULT_CONCURRENCY),
    );
    const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const deadlineMs = request.deadlineMs ?? DEFAULT_DEADLINE_MS;
    let cancelled = false;
    let finished = false;
    let finish: (value: LatencyReport) => void = () => {};
    let signalCancelled: () => void = () => {};
    const cancelPromise = new Promise<'cancelled'>((resolve) => {
      signalCancelled = () => resolve('cancelled');
    });
    const cancelAll = (): void => {
      cancelled = true;
      signalCancelled();
    };
    const completion = new Promise<LatencyReport>((resolve) => {
      finish = resolve;
    });
    const signal = request.signal;
    const onAbort = (): void => {
      cancelAll();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const deadline = setTimeout(() => {
      cancelAll();
    }, deadlineMs);
    deadline.unref?.();

    const finalize = (): void => {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      signal?.removeEventListener('abort', onAbort);
      const complete = measurements.every(
        (entry) => entry !== undefined && entry.status !== 'cancelled',
      );
      finish({
        id,
        profileId: request.profileId,
        generationId: request.generationId ?? null,
        startedAt,
        finishedAt: now().toISOString(),
        measurements: measurements.filter(
          (entry): entry is LatencyMeasurement => entry !== undefined,
        ),
        complete,
      });
    };

    const runOne = async (
      index: number,
      target: LatencyTarget,
    ): Promise<void> => {
      if (cancelled) {
        measurements[index] = {
          target,
          status: 'cancelled',
          delayMs: null,
          error: null,
        };
        return;
      }
      let outcome: number | undefined | 'cancelled' = 'cancelled';
      try {
        outcome = await Promise.race([
          this.deps.client.testProxyDelay(target.name, timeoutMs),
          cancelPromise,
        ]);
      } catch (error) {
        measurements[index] = {
          target,
          status: isTimeoutError(error) ? 'timeout' : 'error',
          delayMs: null,
          error: messageOf(error),
        };
        return;
      }
      if (cancelled || outcome === 'cancelled') {
        measurements[index] = {
          target,
          status: 'cancelled',
          delayMs: null,
          error: null,
        };
        return;
      }
      if (outcome === undefined) {
        measurements[index] = {
          target,
          status: 'timeout',
          delayMs: null,
          error: null,
        };
        return;
      }
      measurements[index] = {
        target,
        status: 'ok',
        delayMs: outcome,
        error: null,
      };
    };

    const worker = async (): Promise<void> => {
      for (;;) {
        const index = nextIndex();
        if (index === null) return;
        const target = request.targets[index];
        if (target === undefined) continue;
        await runOne(index, target);
      }
    };
    let cursor = 0;
    const nextIndex = (): number | null =>
      cursor < request.targets.length ? cursor++ : null;

    void (async () => {
      const workers = Array.from(
        { length: Math.min(concurrency, request.targets.length) },
        () => worker(),
      );
      await Promise.all(workers);
      finalize();
    })();

    const test = new LatencyTest(id, completion, cancelAll);
    return test;
  }
}
