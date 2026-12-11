/**
 * v2 TUI workflows over IPC (tasks 10.4–10.6).
 *
 * These classes hold drafts and read models only. Every effect is a daemon
 * request; failures never mutate the last known saved/applied state.
 */

import {
  normalizeProfileSummary,
  type IpcViewModelClient,
  type TuiProfileSummary,
} from '../ipc-view-model.js';

export interface CallFailure {
  readonly code: string;
  readonly message: string;
}

export type CallResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: CallFailure };

function failure(error: unknown): CallFailure {
  return {
    code:
      typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : 'request_failed',
    message: error instanceof Error ? error.message : String(error),
  };
}

async function call<T>(fn: () => Promise<T>): Promise<CallResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (error) {
    return { ok: false, error: failure(error) };
  }
}

export interface ProfileDetail extends TuiProfileSummary {
  readonly active: string;
  readonly overrideKind: string;
  readonly savedGenerationId: string | null;
  readonly settings: Readonly<Record<string, unknown>>;
}

export function statusLabel(detail: Pick<ProfileDetail, 'active' | 'savedGenerationId'>): string {
  if (detail.savedGenerationId === null) return 'unsaved';
  if (detail.active.startsWith('applied')) return 'applied';
  if (detail.active === 'pending_restart') return 'saved · needs restart';
  if (detail.active === 'saved_pending_start') return 'saved · core stopped';
  if (detail.active === 'recovery_required' || detail.active === 'unconfirmed') {
    return `saved · ${detail.active}`;
  }
  return 'saved · not applied';
}

export class ConfigWorkflow {
  readonly client: IpcViewModelClient;
  scheduleDraft = '';
  scriptDraft: { readonly assetId: string } | null = null;
  preview: {
    readonly fullyValidated: boolean;
    readonly note: string;
    readonly restartRequired: boolean;
  } | null = null;

  constructor(client: IpcViewModelClient) {
    this.client = client;
  }

  list(): Promise<CallResult<TuiProfileSummary[]>> {
    return call(() => this.client.request<TuiProfileSummary[]>('GET', '/v1/app/profiles'));
  }

  detail(profileId: string): Promise<CallResult<ProfileDetail>> {
    return call(async () => {
      // The daemon serves the stored record: `saved` and `schedule` are nested,
      // so a flat cast would show "generation: none" for a saved profile.
      const raw = await this.client.request<Record<string, unknown>>(
        'GET',
        `/v1/app/profiles/${encodeURIComponent(profileId)}`,
      );
      const summary = normalizeProfileSummary(raw);
      if (summary === null) throw new Error('the daemon returned an unreadable profile');
      const schedule =
        typeof raw['schedule'] === 'object' && raw['schedule'] !== null
          ? (raw['schedule'] as Record<string, unknown>)
          : {};
      return {
        ...summary,
        active: summary.active ?? (summary.savedGenerationId === null ? 'saved' : 'applied'),
        overrideKind:
          typeof raw['overrideKind'] === 'string' ? raw['overrideKind'] : 'none',
        settings:
          typeof raw['settings'] === 'object' && raw['settings'] !== null
            ? (raw['settings'] as Record<string, unknown>)
            : {},
        scheduleEnabled: schedule['enabled'] === true,
        nextDueAt:
          typeof schedule['nextDueAt'] === 'string' ? schedule['nextDueAt'] : null,
      };
    });
  }

  setScheduleDraft(interval: string): void {
    this.scheduleDraft = interval;
  }

  validateScheduleDraft(): number | CallFailure {
    const interval = Number(this.scheduleDraft);
    if (!Number.isInteger(interval) || interval < 300 || interval > 604_800) {
      return {
        code: 'invalid_interval',
        message: 'interval must be an integer between 300 and 604800 seconds',
      };
    }
    return interval;
  }

  async saveSchedule(profileId: string): Promise<CallResult<unknown>> {
    const interval = this.validateScheduleDraft();
    if (typeof interval !== 'number') return { ok: false, error: interval };
    return call(() =>
      this.client.request('POST', `/v1/app/profiles/${encodeURIComponent(profileId)}/schedule`, {
        intervalSeconds: interval,
      }),
    );
  }

  async disableSchedule(profileId: string): Promise<CallResult<unknown>> {
    return call(() =>
      this.client.request('DELETE', `/v1/app/profiles/${encodeURIComponent(profileId)}/schedule`),
    );
  }

  setScriptDraft(assetId: string | null): void {
    this.scriptDraft = assetId === null ? null : { assetId };
    this.preview = null;
  }

  async importScript(profileId: string, bytes: Uint8Array): Promise<CallResult<{ assetId: string }>> {
    return call(async () => {
      const result = await this.client.request<{ assetId: string }>(
        'POST',
        `/v1/app/profiles/${encodeURIComponent(profileId)}/overrides/import`,
        {
          kind: 'script',
          bytesBase64: Buffer.from(bytes).toString('base64'),
        },
      );
      this.setScriptDraft(result.assetId);
      return result;
    });
  }

  async previewScript(
    profileId: string,
    runScript: boolean,
    assetId?: string,
  ): Promise<CallResult<unknown>> {
    return call(async () => {
      const result = await this.client.request<{
        fullyValidated: boolean;
        note: string;
        restartRequired: boolean;
      }>(
        'POST',
        `/v1/app/profiles/${encodeURIComponent(profileId)}/overrides/preview`,
        { runScript, ...(assetId === undefined ? {} : { asset: assetId }) },
      );
      this.preview = {
        fullyValidated: result.fullyValidated === true,
        note: result.note,
        restartRequired: result.restartRequired === true,
      };
      return result;
    });
  }

  async applyScript(profileId: string, assetId?: string): Promise<CallResult<unknown>> {
    const selected = assetId ?? this.scriptDraft?.assetId;
    if (selected === undefined) {
      return {
        ok: false,
        error: { code: 'invalid_request', message: 'select or import a script version first' },
      };
    }
    return call(async () => {
      const result = await this.client.request(
        'POST',
        `/v1/app/profiles/${encodeURIComponent(profileId)}/overrides/bind`,
        { asset: selected },
      );
      // The daemon only confirms a binding after a successful publish/save.
      this.scriptDraft = null;
      this.preview = null;
      return result;
    });
  }

  async overrides(
    profileId: string,
  ): Promise<CallResult<{ readonly binding: unknown; readonly assets: readonly Record<string, unknown>[] }>> {
    return call(() =>
      this.client.request<{
        binding: unknown;
        assets: readonly Record<string, unknown>[];
      }>(
        'GET',
        `/v1/app/profiles/${encodeURIComponent(profileId)}/overrides`,
      ),
    );
  }

  /**
   * Stop only one override slot. Sending a blanket un-bind would also drop the
   * plain and mixin bindings the user never asked to remove.
   */
  disableOverride(profileId: string, kind: 'plain' | 'script' | 'mixin'): Promise<CallResult<unknown>> {
    return call(async () => {
      const result = await this.client.request(
        'POST',
        `/v1/app/profiles/${encodeURIComponent(profileId)}/overrides/disable`,
        { kind },
      );
      if (kind === 'script') this.scriptDraft = null;
      this.preview = null;
      return result;
    });
  }

  disableScript(profileId: string): Promise<CallResult<unknown>> {
    return this.disableOverride(profileId, 'script');
  }

  async switchProfile(profileId: string): Promise<CallResult<unknown>> {
    return call(() =>
      this.client.request('POST', `/v1/app/profiles/${encodeURIComponent(profileId)}/use`),
    );
  }
}

export interface NodeTarget {
  readonly key: string;
  readonly name: string;
  readonly group: string;
  readonly provider: string | null;
}

export interface LatencyRow {
  readonly key: string;
  readonly name: string;
  readonly delayMs: number | null;
  readonly status: 'ok' | 'timeout' | 'error' | 'cancelled' | 'untested';
}

/**
 * Which group to open first.
 *
 * The controller always reports its built-in `GLOBAL` group (every node). Picking
 * it by name order meant opening Proxies on a catalogue entry nobody selects and
 * probing every node instead of the real exit group. The daemon's `mainGroup`
 * (the final `MATCH` target) wins; `PROXY` is the historical convention; anything
 * but `GLOBAL` beats falling back to it.
 */
export function defaultGroupOf(
  groups: Readonly<Record<string, unknown>>,
  mainGroup: string | null,
): string | null {
  const names = Object.keys(groups);
  if (names.length === 0) return null;
  if (mainGroup !== null && names.includes(mainGroup)) return mainGroup;
  if (names.includes('PROXY')) return 'PROXY';
  const user = names.filter((name) => name !== 'GLOBAL').sort();
  return user[0] ?? names.sort()[0] ?? null;
}

export class NodeWorkflow {
  readonly client: IpcViewModelClient;
  groups: Record<string, Record<string, unknown>> = {};
  group = '';
  /** The applied config's exit group; `null` when the daemon cannot tell. */
  mainGroup: string | null = null;
  focusedKey: string | null = null;
  sort: 'name' | 'latency' = 'name';
  testedGeneration: string | null = null;
  /** Identity the daemon reported when it accepted the probe. */
  testedProfileId: string | null = null;
  testedOperationId: string | null = null;
  testedGroup: string | null = null;
  readonly results = new Map<string, LatencyRow>();

  constructor(client: IpcViewModelClient) {
    this.client = client;
  }

  async load(): Promise<CallResult<readonly string[]>> {
    return call(async () => {
      const raw = await this.client.request<Record<string, unknown>>(
        'GET',
        '/v1/app/proxies',
      );
      const proxies =
        typeof raw['proxies'] === 'object' && raw['proxies'] !== null
          ? (raw['proxies'] as Record<string, unknown>)
          : raw;
      this.groups = {};
      for (const [name, value] of Object.entries(proxies)) {
        if (typeof value !== 'object' || value === null) continue;
        const entry = value as Record<string, unknown>;
        if (Array.isArray(entry['all'])) {
          this.groups[name] = entry;
        }
      }
      const names = Object.keys(this.groups).sort();
      this.mainGroup = typeof raw['mainGroup'] === 'string' ? raw['mainGroup'] : null;
      if (this.group === '' && names.length > 0) {
        this.group = defaultGroupOf(this.groups, this.mainGroup) as string;
      }
      return names;
    });
  }

  targets(): readonly NodeTarget[] {
    const entry = this.groups[this.group];
    const all = Array.isArray(entry?.['all']) ? (entry?.['all'] as unknown[]) : [];
    const targets = all
      .filter((item): item is string => typeof item === 'string')
      .map((name) => ({
        key: `${this.group}/${name}`,
        name,
        group: this.group,
        provider: null,
      }));
    const sorted = [...targets].sort((left, right) =>
      this.sort === 'latency'
        ? ((this.results.get(left.key)?.delayMs ?? Number.POSITIVE_INFINITY) -
            (this.results.get(right.key)?.delayMs ?? Number.POSITIVE_INFINITY)) ||
          left.name.localeCompare(right.name)
        : left.name.localeCompare(right.name),
    );
    return sorted;
  }

  focus(key: string): void {
    this.focusedKey = key;
  }

  async setGroup(group: string): Promise<void> {
    this.group = group;
    this.results.clear();
    this.testedGeneration = null;
    this.testedProfileId = null;
    this.testedOperationId = null;
    this.testedGroup = null;
    this.focusedKey = null;
  }

  /** Explicit test only; loading/selecting a group never starts a probe. */
  async test(generationId: string | null): Promise<CallResult<readonly LatencyRow[]>> {
    return call(async () => {
      const report = await this.client.request<{
        profileId?: string;
        generationId?: string | null;
        group?: string | null;
        operationId?: string | null;
        measurements?: readonly {
          target?: { key?: string; name?: string };
          status?: LatencyRow['status'];
          delayMs?: number | null;
        }[];
      }>('POST', '/v1/app/proxies/test', { group: this.group });
      const measurements = Array.isArray(report?.measurements) ? report.measurements : [];
      if (measurements.length === 0) {
        throw new Error(`the daemon returned no measurements for group ${this.group}`);
      }
      const targets = this.targets();
      const byName = new Map(targets.map((target) => [target.name, target]));
      const myKeys = new Set(targets.map((target) => target.key));
      // The daemon stamps the identity it probed; only an older daemon without
      // the field falls back to the generation the caller asked about.
      this.testedGeneration =
        typeof report.generationId === 'string' ? report.generationId : generationId;
      this.testedProfileId =
        typeof report.profileId === 'string' ? report.profileId : this.testedProfileId;
      this.results.clear();
      for (const measurement of measurements) {
        const name = typeof measurement.target?.name === 'string' ? measurement.target.name : '';
        const reported = typeof measurement.target?.key === 'string' ? measurement.target.key : '';
        // The daemon names targets `<group>/<node>`; accept a bare or
        // otherwise-namespaced key only when it resolves to one of our nodes.
        const target = byName.get(name) ?? targets.find((entry) => entry.key === reported);
        const key = target?.key ?? (myKeys.has(reported) ? reported : null);
        if (key === null) continue;
        this.results.set(key, {
          key,
          name: target?.name ?? name,
          delayMs: measurement.status === 'ok' ? (measurement.delayMs ?? null) : null,
          status: measurement.status ?? 'error',
        });
      }
      if (this.results.size === 0) {
        throw new Error('no measurement matched a node in this group');
      }
      return this.targets().map(
        (target) =>
          this.results.get(target.key) ?? {
            key: target.key,
            name: target.name,
            delayMs: null,
            status: 'untested',
          },
      );
    });
  }

  isStale(generationId: string | null): boolean {
    return this.testedGeneration !== null && this.testedGeneration !== generationId;
  }

  async select(): Promise<CallResult<unknown>> {
    if (this.focusedKey === null) {
      return {
        ok: false,
        error: { code: 'invalid_request', message: 'focus a node first' },
      };
    }
    const target = this.targets().find((entry) => entry.key === this.focusedKey);
    if (target === undefined) {
      return {
        ok: false,
        error: { code: 'invalid_request', message: 'the focused node is no longer in this group' },
      };
    }
    return call(async () => {
      const result = await this.client.request<{ readonly verified?: boolean }>(
        'POST',
        '/v1/app/proxies/select',
        { group: target.group, node: target.name },
      );
      if (result?.verified === false) {
        throw new Error(`the controller did not confirm ${target.group}/${target.name}`);
      }
      return result;
    });
  }

  /** Public network access happens only when this explicit action is called. */
  async checkExit(): Promise<CallResult<unknown>> {
    return call(() => this.client.request('GET', '/v1/app/ip'));
  }
}

export interface OperationView {
  readonly operationId: string;
  readonly kind: string;
  readonly state: string;
  readonly stage: string | null;
  readonly acceptedAt: string;
  readonly updatedAt: string;
  readonly finishedAt: string | null;
  readonly elapsedMs: number;
  readonly failure: string | null;
  readonly error: { readonly code: string; readonly message: string } | null;
  /** Bounded JSON rendering of the persisted result, when there is one. */
  readonly result: string | null;
}

const MAX_RESULT_CHARS = 240;

function operationResult(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  let rendered: string;
  try {
    rendered = JSON.stringify(value);
  } catch {
    return null;
  }
  if (typeof rendered !== 'string' || rendered === '' || rendered === 'null') return null;
  return rendered.length > MAX_RESULT_CHARS
    ? `${rendered.slice(0, MAX_RESULT_CHARS)}…`
    : rendered;
}

function operationError(value: unknown): { code: string; message: string } | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const code = typeof record['code'] === 'string' ? record['code'] : 'operation_failed';
  const message = typeof record['message'] === 'string' ? record['message'] : code;
  return { code, message };
}

export class ActivityWorkflow {
  readonly client: IpcViewModelClient;
  readonly limit: number;
  items: OperationView[] = [];
  selected = 0;
  detailOpen = false;
  offline = false;
  readonly now: () => Date;

  constructor(
    client: IpcViewModelClient,
    options: { readonly limit?: number; readonly now?: () => Date } = {},
  ) {
    this.client = client;
    this.limit = options.limit ?? 100;
    this.now = options.now ?? (() => new Date());
  }

  private bounded(items: readonly OperationView[]): OperationView[] {
    return items.slice(0, this.limit);
  }

  async load(): Promise<CallResult<readonly OperationView[]>> {
    const result = await call(() =>
      this.client.request<{
        operations: readonly Record<string, unknown>[];
      }>('GET', '/v1/operations?limit=100'),
    );
    if (!result.ok) {
      this.offline = true;
      return result;
    }
    this.offline = false;
    this.items = this.bounded(
      (result.data.operations ?? []).map((record) => {
        const acceptedAt = typeof record['acceptedAt'] === 'string' ? record['acceptedAt'] : '';
        const updatedAt = typeof record['updatedAt'] === 'string' ? record['updatedAt'] : acceptedAt;
        const finishedAt = typeof record['finishedAt'] === 'string' ? record['finishedAt'] : null;
        const error = operationError(record['error']);
        return {
          operationId: String(record['operationId'] ?? ''),
          kind: String(record['kind'] ?? 'unknown'),
          state: String(record['state'] ?? 'unknown'),
          stage: typeof record['stage'] === 'string' ? record['stage'] : null,
          acceptedAt,
          updatedAt,
          finishedAt,
          elapsedMs: Math.max(0, Date.parse(finishedAt ?? updatedAt) - Date.parse(acceptedAt)),
          failure: typeof record['failure'] === 'string'
            ? record['failure']
            : error === null
              ? null
              : `${error.code}: ${error.message}`,
          error,
          result: operationResult(record['result']),
        };
      }),
    );
    this.selected = Math.min(this.selected, Math.max(0, this.items.length - 1));
    return { ok: true, data: this.items };
  }

  focus(index: number): void {
    this.selected = Math.min(Math.max(0, index), Math.max(0, this.items.length - 1));
  }

  openDetail(): void {
    this.detailOpen = true;
  }

  /** Closing a detail must not cancel the accepted operation. */
  closeDetail(): void {
    this.detailOpen = false;
  }

  async cancel(): Promise<CallResult<unknown>> {
    const item = this.items[this.selected];
    if (item === undefined) {
      return {
        ok: false,
        error: { code: 'invalid_request', message: 'no operation is selected' },
      };
    }
    return call(() =>
      this.client.request(
        'POST',
        `/v1/operations/${encodeURIComponent(item.operationId)}/cancel`,
      ),
    );
  }
}

export interface ConnectionRow {
  readonly id: string;
  readonly host: string;
  /** Resolved destination address; mihomo keeps this in `metadata`. */
  readonly destination: string;
  readonly rule: string;
  readonly chains: readonly string[];
  readonly download: number;
  readonly upload: number;
  /**
   * False when the daemon reported neither counter. `download`/`upload` stay 0
   * for the callers that predate this flag, but a screen that claims to show a
   * measurement must not present that 0 as one.
   */
  readonly trafficReported?: boolean;
}

export class ConnectionsWorkflow {
  readonly client: IpcViewModelClient;
  rows: ConnectionRow[] = [];
  selected = 0;

  constructor(client: IpcViewModelClient) {
    this.client = client;
  }

  async load(): Promise<CallResult<readonly ConnectionRow[]>> {
    return call(async () => {
      const raw = await this.client.request<Record<string, unknown>>(
        'GET',
        '/v1/app/connections',
      );
      const list = Array.isArray(raw['connections']) ? raw['connections'] : [];
      this.rows = list
        .filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null)
        .map((entry) => {
          const metadata =
            typeof entry['metadata'] === 'object' && entry['metadata'] !== null
              ? (entry['metadata'] as Record<string, unknown>)
              : {};
          const field = (...names: readonly string[]): string => {
            for (const name of names) {
              const value = metadata[name] ?? entry[name];
              if (typeof value === 'string' && value !== '') return value;
            }
            return '';
          };
          const destination = field('destinationIP', 'remoteDestination', 'destination');
          return {
            id: String(entry['id'] ?? ''),
            // A connection without a sniffed host still needs to be identifiable.
            host: field('host', 'sniffHost', 'destinationIP', 'remoteDestination') || destination,
            destination,
            rule: field('rule', 'rulePayload'),
            chains: Array.isArray(entry['chains'])
              ? entry['chains'].filter((item): item is string => typeof item === 'string')
              : [],
            download: typeof entry['download'] === 'number' ? entry['download'] : 0,
            upload: typeof entry['upload'] === 'number' ? entry['upload'] : 0,
            trafficReported:
              typeof entry['download'] === 'number' || typeof entry['upload'] === 'number',
          };
        });
      this.selected = Math.min(this.selected, Math.max(0, this.rows.length - 1));
      return this.rows;
    });
  }

  focus(index: number): void {
    this.selected = Math.min(Math.max(0, index), Math.max(0, this.rows.length - 1));
  }

  async closeSelected(): Promise<CallResult<unknown>> {
    const row = this.rows[this.selected];
    if (row === undefined) {
      return {
        ok: false,
        error: { code: 'invalid_request', message: 'no connection is selected' },
      };
    }
    return call(() =>
      this.client.request(
        'DELETE',
        `/v1/app/connections/${encodeURIComponent(row.id)}`,
      ),
    );
  }

  async closeAll(): Promise<CallResult<unknown>> {
    return call(() => this.client.request('DELETE', '/v1/app/connections'));
  }
}

export interface LogRow {
  readonly time: string;
  readonly type: string;
  readonly payload: string;
}

export class LogsWorkflow {
  readonly client: IpcViewModelClient;
  rows: LogRow[] = [];
  selected = 0;
  /** Set when the manager cannot read its controller log stream. */
  streamError: string | null = null;
  /** Set when the last load failed; rows above are the last good snapshot. */
  readError: string | null = null;

  constructor(client: IpcViewModelClient) {
    this.client = client;
  }

  async load(filter = ''): Promise<CallResult<readonly LogRow[]>> {
    const result = await call(async () => {
      const query = new URLSearchParams({ limit: '200', filter });
      type LogReply =
        | readonly LogRow[]
        | { readonly lines?: readonly LogRow[]; readonly streamError?: string | null };
      const value: LogReply = await this.client.request<LogReply>(
        'GET',
        `/v1/app/logs?${query.toString()}`,
      );
      const envelope = Array.isArray(value)
        ? null
        : (value as { readonly lines?: readonly LogRow[]; readonly streamError?: string | null });
      const lines = envelope === null
        ? (value as readonly LogRow[])
        : Array.isArray(envelope.lines)
          ? envelope.lines
          : [];
      this.streamError =
        envelope !== null && typeof envelope.streamError === 'string'
          ? envelope.streamError
          : null;
      this.rows = [...lines];
      this.selected = Math.min(this.selected, Math.max(0, this.rows.length - 1));
      return this.rows;
    });
    this.readError = result.ok ? null : result.error.message;
    return result;
  }

  focus(index: number): void {
    this.selected = Math.min(Math.max(0, index), Math.max(0, this.rows.length - 1));
  }

  async clear(): Promise<CallResult<unknown>> {
    return call(() => this.client.request('DELETE', '/v1/app/logs'));
  }

  async setLevel(level: string): Promise<CallResult<unknown>> {
    return call(() => this.client.request('POST', '/v1/app/logs', { level }));
  }
}
