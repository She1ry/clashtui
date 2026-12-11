/**
 * IPC-backed TUI view model (task 10.3).
 *
 * The TUI reads through the daemon only. This module imports no controller,
 * state writer or lock implementation; it exposes immutable snapshots so a
 * resize or navigation cannot trigger a business action.
 */

export interface IpcViewModelClient {
  status<T = unknown>(): Promise<T>;
  request<T = unknown>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<T>;
}

export interface TuiProfileSummary {
  readonly profileId: string;
  readonly name: string;
  readonly sourceKind: string;
  readonly active?: string;
  readonly savedGenerationId: string | null;
  readonly scheduleEnabled: boolean;
  readonly nextDueAt: string | null;
}

export interface TuiSnapshot {
  readonly status: unknown;
  readonly profiles: readonly TuiProfileSummary[];
  readonly loadedAt: string;
  readonly error: { readonly code: string; readonly message: string } | null;
}

/** Map one raw state record (`saved`/`schedule` nested) to the flat summary. */
export function normalizeProfileSummary(value: unknown): TuiProfileSummary | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record['profileId'] !== 'string' || typeof record['name'] !== 'string') {
    return null;
  }
  return {
    profileId: record['profileId'],
    name: record['name'],
    sourceKind: typeof record['sourceKind'] === 'string' ? record['sourceKind'] : 'unknown',
    ...(typeof record['active'] === 'string' ? { active: record['active'] } : {}),
    savedGenerationId: typeof record['savedGenerationId'] === 'string'
      ? record['savedGenerationId']
      : typeof (record['saved'] as Record<string, unknown> | undefined)?.['generationId'] === 'string'
        ? ((record['saved'] as Record<string, unknown>)['generationId'] as string)
        : null,
    scheduleEnabled: record['scheduleEnabled'] === true ||
      (record['schedule'] as Record<string, unknown> | undefined)?.['enabled'] === true,
    nextDueAt: typeof record['nextDueAt'] === 'string'
      ? record['nextDueAt']
      : typeof (record['schedule'] as Record<string, unknown> | undefined)?.['nextDueAt'] === 'string'
        ? ((record['schedule'] as Record<string, unknown>)['nextDueAt'] as string)
        : null,
  };
}

export class IpcViewModel {
  private readonly client: IpcViewModelClient;
  private readonly now: () => Date;
  private current: TuiSnapshot;
  private inFlight: Promise<TuiSnapshot> | null = null;
  private readonly listeners = new Set<(snapshot: TuiSnapshot) => void>();

  constructor(client: IpcViewModelClient, options: { readonly now?: () => Date } = {}) {
    this.client = client;
    this.now = options.now ?? (() => new Date());
    this.current = {
      status: null,
      profiles: [],
      loadedAt: this.now().toISOString(),
      error: null,
    };
  }

  get snapshot(): TuiSnapshot {
    return this.current;
  }

  subscribe(listener: (snapshot: TuiSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private publish(next: TuiSnapshot): TuiSnapshot {
    this.current = next;
    for (const listener of this.listeners) listener(next);
    return next;
  }

  /** Coalesces concurrent loads; failure keeps the last good snapshot data. */
  async load(): Promise<TuiSnapshot> {
    if (this.inFlight !== null) return this.inFlight;
    this.inFlight = (async () => {
      try {
        const [status, rawProfiles] = await Promise.all([
          this.client.status(),
          this.client.request<unknown[]>('GET', '/v1/app/profiles'),
        ]);
        const profiles = Array.isArray(rawProfiles)
          ? rawProfiles
              .map(normalizeProfileSummary)
              .filter((entry): entry is TuiProfileSummary => entry !== null)
          : [];
        return this.publish({
          status,
          profiles,
          loadedAt: this.now().toISOString(),
          error: null,
        });
      } catch (error) {
        const code =
          typeof (error as { code?: unknown }).code === 'string'
            ? ((error as { code: string }).code)
            : 'load_failed';
        return this.publish({
          ...this.current,
          loadedAt: this.now().toISOString(),
          error: {
            code,
            message: error instanceof Error ? error.message : String(error),
          },
        });
      } finally {
        this.inFlight = null;
      }
    })();
    return this.inFlight;
  }
}
