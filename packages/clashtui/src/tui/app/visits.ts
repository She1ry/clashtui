/**
 * Proxies page-entry group test (task 5.3).
 *
 * A visit starts when the page is entered and ends when it is left. Within one
 * visit the page submits **at most one** `no-wait` probe for the group that was
 * selected on entry:
 *
 * - re-renders, scrolling and switching groups never submit again;
 * - leaving before the catalog/group is ready discards the round (nothing is
 *   sent), while an already-accepted operation keeps converging;
 * - re-entering first looks for a running operation with the same
 *   profile/generation/group identity and reattaches to it instead of starting
 *   a second round;
 * - the result is stamped with the identity it was started with, so a late
 *   result after a profile switch never marks the new profile as tested;
 * - nothing here calls `select`; a probe result is data only.
 */

export interface RoundMeasurement {
  readonly key: string;
  readonly name: string;
  readonly delayMs: number | null;
  readonly status: 'ok' | 'timeout' | 'error' | 'untested';
}

export type RoundState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'pending' }
  | {
      readonly kind: 'accepted';
      readonly operationId: string;
      readonly acceptedAt: string;
      readonly elapsedMs: number;
      readonly reattached: boolean;
    }
  | {
      readonly kind: 'done';
      readonly operationId: string | null;
      readonly finishedAt: string;
      readonly elapsedMs: number;
      readonly measurements: readonly RoundMeasurement[];
    }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'discarded' };

export interface RoundIdentity {
  readonly profileId: string | null;
  readonly generationId: string | null;
  readonly group: string;
}

export interface ProxiesVisitDeps {
  readonly request: <T>(method: string, path: string, body?: unknown) => Promise<T>;
  readonly now: () => Date;
  readonly targets: () => readonly { readonly key: string; readonly name: string }[];
  readonly applyResults: (
    measurements: readonly RoundMeasurement[],
    identity: RoundIdentity,
  ) => void;
  readonly onChange: (state: RoundState) => void;
}

function subject(identity: RoundIdentity): string {
  return [identity.profileId ?? '', identity.generationId ?? '', identity.group].join('@');
}

function mapMeasurements(
  value: unknown,
  targets: readonly { readonly key: string; readonly name: string }[],
  group: string,
): readonly RoundMeasurement[] {
  const root =
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const list = Array.isArray(root['measurements']) ? (root['measurements'] as unknown[]) : [];
  // A measurement belongs to the group the round was started for. Matching by
  // bare name let a late result for `PROXY/Tokyo 01` land on `AUTO/Tokyo 01`
  // after the operator switched groups.
  const scoped = targets.filter((target) => target.key.startsWith(`${group}/`));
  const byName = new Map(scoped.map((target) => [target.name, target]));
  const byKey = new Map(scoped.map((target) => [target.key, target]));
  const result: RoundMeasurement[] = [];
  for (const entry of list) {
    const row =
      typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : {};
    const target =
      typeof row['target'] === 'object' && row['target'] !== null
        ? (row['target'] as Record<string, unknown>)
        : {};
    const name = typeof target['name'] === 'string' ? target['name'] : '';
    const reported = typeof target['key'] === 'string' ? target['key'] : '';
    const match = byName.get(name) ?? byKey.get(reported);
    if (match === undefined) continue;
    const status = row['status'];
    const delay = row['delayMs'];
    result.push({
      key: match.key,
      name: match.name,
      delayMs: status === 'ok' && typeof delay === 'number' ? delay : null,
      status: status === 'ok' || status === 'timeout' || status === 'error' ? status : 'untested',
    });
  }
  return result;
}

export class ProxiesVisitController {
  private readonly deps: ProxiesVisitDeps;
  private visit = 0;
  private state: RoundState = { kind: 'idle' };
  private identity: RoundIdentity | null = null;
  private submittedVisit = -1;
  private startedAt: string | null = null;

  constructor(deps: ProxiesVisitDeps) {
    this.deps = deps;
  }

  get round(): RoundState {
    return this.state;
  }

  /** Begin a new visit; the previous round's state is discarded. */
  enter(): void {
    this.visit += 1;
    this.identity = null;
    this.startedAt = null;
    this.set({ kind: 'pending' });
  }

  /** Leave the page. An unsubmitted round never runs; an accepted one keeps going. */
  leave(): void {
    if (this.state.kind === 'pending' || this.state.kind === 'idle') {
      this.set({ kind: 'discarded' });
    }
  }

  /**
   * Submit the one probe for this visit. Called when the catalog and current
   * group are ready; repeated calls for the same visit do nothing.
   */
  async begin(identity: RoundIdentity): Promise<void> {
    if (this.state.kind !== 'pending') return;
    if (this.submittedVisit === this.visit) return;
    this.submittedVisit = this.visit;
    this.identity = identity;
    this.startedAt = this.deps.now().toISOString();

    // A daemon capability gap or an offline daemon must not look like a probe.
    try {
      if (await this.reattach(identity)) return;
      const accepted = await this.deps.request<{
        operationId?: string | null;
        state?: string;
        profileId?: string;
        generationId?: string | null;
        group?: string | null;
        acceptedAt?: string;
      }>('POST', '/v1/app/proxies/test', { group: identity.group, noWait: true });
      const operationId =
        typeof accepted.operationId === 'string' && accepted.operationId !== ''
          ? accepted.operationId
          : null;
      if (operationId === null) {
        // An older daemon ignored no-wait and answered synchronously.
        const done = this.deps.now().toISOString();
        const measurements = mapMeasurements(accepted, this.deps.targets(), identity.group);
        this.deps.applyResults(measurements, identity);
        this.set({
          kind: 'done',
          operationId: null,
          finishedAt: done,
          elapsedMs: Math.max(0, Date.parse(done) - Date.parse(this.startedAt)),
          measurements,
        });
        return;
      }
      this.set({
        kind: 'accepted',
        operationId,
        acceptedAt:
          typeof accepted.acceptedAt === 'string' ? accepted.acceptedAt : this.startedAt,
        elapsedMs: 0,
        reattached: false,
      });
    } catch (error) {
      this.set({
        kind: 'failed',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Look for a running probe with the same identity and join it. */
  private async reattach(identity: RoundIdentity): Promise<boolean> {
    try {
      const page = await this.deps.request<{
        operations?: readonly {
          operationId?: string;
          kind?: string;
          state?: string;
          subject?: string | null;
          acceptedAt?: string;
        }[];
      }>('GET', '/v1/operations?limit=100');
      const operations = Array.isArray(page.operations) ? page.operations : [];
      const wanted = subject(identity);
      const running = operations.find(
        (entry) =>
          entry.kind === 'proxy.test' &&
          entry.subject === wanted &&
          (entry.state === 'queued' || entry.state === 'running') &&
          typeof entry.operationId === 'string',
      );
      if (running === undefined || typeof running.operationId !== 'string') return false;
      this.set({
        kind: 'accepted',
        operationId: running.operationId,
        acceptedAt: running.acceptedAt ?? (this.startedAt ?? ''),
        elapsedMs: 0,
        reattached: true,
      });
      return true;
    } catch {
      return false;
    }
  }

  /** Poll the accepted operation; called on a timer while the page is open. */
  async poll(): Promise<void> {
    if (this.state.kind !== 'accepted') return;
    const identity = this.identity;
    if (identity === null) return;
    const operationId = this.state.operationId;
    try {
      const reply = await this.deps.request<{
        operation?: {
          state?: string;
          finishedAt?: string | null;
          result?: unknown;
          error?: { message?: string } | null;
        };
      }>('GET', `/v1/operations/${encodeURIComponent(operationId)}`);
      const operation = reply.operation;
      if (operation === undefined) return;
      const state = operation.state ?? 'running';
      if (state === 'succeeded') {
        const measurements = mapMeasurements(operation.result, this.deps.targets(), identity.group);
        this.deps.applyResults(measurements, identity);
        const finishedAt = operation.finishedAt ?? this.deps.now().toISOString();
        this.set({
          kind: 'done',
          operationId,
          finishedAt,
          elapsedMs: Math.max(
            0,
            Date.parse(finishedAt) - Date.parse(this.state.acceptedAt),
          ),
          measurements,
        });
        return;
      }
      if (state === 'failed' || state === 'cancelled') {
        this.set({
          kind: 'failed',
          message: operation.error?.message ?? `the probe ${state}`,
        });
        return;
      }
      this.set({
        ...this.state,
        elapsedMs: Math.max(0, this.deps.now().getTime() - Date.parse(this.state.acceptedAt)),
      });
    } catch {
      // A transient read failure keeps the accepted round; the next poll retries.
    }
  }

  private set(state: RoundState): void {
    this.state = state;
    this.deps.onChange(state);
  }
}
