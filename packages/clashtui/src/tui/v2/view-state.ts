/**
 * Pure view-state helpers shared by the production v2 shell and its tests.
 *
 * Everything here is a decision taken from data the shell already has: no
 * request, no draft mutation and no layout side effect. Keeping them out of the
 * component makes the focus/outcome rules testable without a terminal.
 */

import type { ShellView } from '../shell.js';

/** Rows the shell keeps for its notice, action bar and shortcut hint. */
export const SHELL_FOOTER_ROWS = 3;

/** One semantic verdict for a daemon reply that returned without throwing. */
/**
 * Cross-page blocking state (task 4.5).
 *
 * A banner is derived from the snapshot, never from a page's own notice: it
 * stays visible on every page and can only disappear when the underlying state
 * clears. Closing an error detail does not resolve it.
 */
export type GlobalBannerCode =
  | 'daemon_offline'
  | 'recovery_required'
  | 'pending_restart'
  | 'unconfirmed';

export interface GlobalBanner {
  readonly code: GlobalBannerCode;
  readonly tone: 'danger' | 'warning';
  readonly text: string;
  readonly actionHint: string;
}

function applyStates(snapshot: { readonly status?: unknown }): readonly {
  readonly name: string;
  readonly kind: string;
}[] {
  const status = record(snapshot.status);
  const state = record(status?.['state']);
  const profiles = record(state?.['profiles']);
  if (profiles === null) return [];
  const result: { name: string; kind: string }[] = [];
  for (const value of Object.values(profiles)) {
    const profile = record(value);
    const apply = record(profile?.['apply']);
    const kind = text(apply?.['kind']);
    if (kind === null) continue;
    result.push({
      name: text(profile?.['name']) ?? text(profile?.['profileId']) ?? 'profile',
      kind,
    });
  }
  return result;
}

/**
 * Global banners for the current snapshot. Ordered most severe first; the UI
 * shows exactly these and nothing page-local in the banner region.
 */
export function globalBanners(snapshot: {
  readonly status?: unknown;
  readonly error?: { readonly message: string } | null;
}): readonly GlobalBanner[] {
  const banners: GlobalBanner[] = [];
  if (snapshot.error !== null && snapshot.error !== undefined) {
    banners.push({
      code: 'daemon_offline',
      tone: 'danger',
      text: `daemon offline: ${snapshot.error.message}`,
      actionHint: 'showing the last snapshot; retry when it returns',
    });
  }
  const states = applyStates(snapshot);
  const recovering = states.filter((entry) => entry.kind === 'recovery_required');
  if (recovering.length > 0) {
    banners.push({
      code: 'recovery_required',
      tone: 'danger',
      text: `recovery required for ${recovering.map((entry) => entry.name).join(', ')}`,
      actionHint: 'open Activity to inspect the interrupted operation',
    });
  }
  const pending = states.filter((entry) => entry.kind === 'pending_restart');
  if (pending.length > 0) {
    banners.push({
      code: 'pending_restart',
      tone: 'warning',
      text: `restart required to apply ${pending.map((entry) => entry.name).join(', ')}`,
      actionHint: 'the saved generation is not in effect yet',
    });
  }
  const unconfirmed = states.filter((entry) => entry.kind === 'unconfirmed');
  if (unconfirmed.length > 0 && snapshot.error === null) {
    banners.push({
      code: 'unconfirmed',
      tone: 'warning',
      text: `the controller did not confirm ${unconfirmed.map((entry) => entry.name).join(', ')}`,
      actionHint: 'check the exit IP and the active node before relying on it',
    });
  }
  return banners;
}

export interface OutcomeVerdict {
  readonly tone: 'success' | 'warning' | 'danger';
  readonly message: string | null;
}

const FAILED_OUTCOME = /fail|error|abort|rollback|reject|unverified|not_applied/;
const WARNING_OUTCOME = /pending|unconfirmed|stale|restart|partial/;

function text(value: unknown): string | null {
  if (typeof value === 'string') return value === '' ? null : value;
  return null;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * A request that resolved can still carry a business failure. The daemon
 * reports these as `outcome`, `state`, `verified` or `error` fields; a bare
 * object is not evidence of success.
 */
export function classifyOutcome(value: unknown): OutcomeVerdict {
  const body = record(value);
  if (body === null) return { tone: 'success', message: null };

  const outcome = text(body['outcome'])?.toLowerCase() ?? null;
  const state = text(body['state'])?.toLowerCase() ?? null;
  const error = record(body['error']);
  const errorMessage =
    error === null
      ? text(body['failure']) ?? text(body['message'])
      : text(error['code']) === null
        ? text(error['message'])
        : `${String(error['code'])}: ${text(error['message']) ?? 'failed'}`;

  if (body['verified'] === false) {
    return { tone: 'danger', message: 'the controller did not confirm the change' };
  }
  if (error !== null || errorMessage !== null) {
    return { tone: 'danger', message: errorMessage ?? 'the daemon reported an error' };
  }
  if (outcome !== null && FAILED_OUTCOME.test(outcome)) {
    return { tone: 'danger', message: `outcome: ${outcome}` };
  }
  if (state !== null && (state.startsWith('fail') || state === 'cancelled' || state === 'rejected')) {
    return { tone: 'danger', message: `state: ${state}` };
  }
  // Saved but not in effect: not a failure, and not success either. The next step
  // is what the user needs, so it belongs in the message.
  if (state !== null && (state === 'saved_pending_start' || state === 'pending_restart')) {
    return {
      tone: 'warning',
      message: `saved, but the running core still uses the previous config; restart or start the core to apply it (state: ${state})`,
    };
  }
  if (outcome !== null && WARNING_OUTCOME.test(outcome)) {
    return { tone: 'warning', message: `outcome: ${outcome}` };
  }
  if (state !== null && (state === 'accepted' || state === 'running')) {
    return { tone: 'warning', message: `state: ${state}` };
  }
  if (outcome !== null) return { tone: 'success', message: `outcome: ${outcome}` };
  return { tone: 'success', message: null };
}

/**
 * The one line the user sees after an action. The verdict decides the wording:
 * a failure must state its reason, never reuse the success copy, and a
 * saved-but-not-applied result is a warning with a next step.
 */
export function outcomeFeedback(
  verdict: OutcomeVerdict,
  success: string,
  label: string,
): { readonly tone: 'success' | 'warning' | 'danger'; readonly text: string } {
  if (verdict.tone === 'success') return { tone: 'success', text: success };
  return {
    tone: verdict.tone,
    text: verdict.message ?? `${label}: no reason reported`,
  };
}

/**
 * One line for an exit-IP report: the address plus only the caveats that change
 * its meaning. The raw report JSON is never rendered.
 */
export function formatExitIp(value: unknown): string {
  if (typeof value !== 'object' || value === null) return 'unknown';
  const report = value as Record<string, unknown>;
  const ip = typeof report['ip'] === 'string' && report['ip'] !== '' ? report['ip'] : 'unknown';
  const notes: string[] = [];
  if (report['transport'] === 'direct') notes.push('direct, not the proxy');
  if (report['consistent'] === false) notes.push('sources disagree');
  return notes.length === 0 ? ip : `${ip} (${notes.join(', ')})`;
}

/**
 * Build the record from a report: the address for display plus the provenance
 * the daily dashboard shows (source, target, region). Nothing is inferred — a
 * field the report omits stays `null`.
 */
export function exitRecordFrom(value: unknown): {
  readonly value: string;
  readonly region: ExitRegionRecord | null;
  readonly sourceId: string | null;
  readonly target: string | null;
  readonly fresh: boolean;
} {
  if (typeof value !== 'object' || value === null) {
    return { value: 'unknown', region: null, sourceId: null, target: null, fresh: false };
  }
  const report = value as Record<string, unknown>;
  const regionRaw = report['region'];
  const region =
    typeof regionRaw === 'object' && regionRaw !== null
      ? (regionRaw as Record<string, unknown>)
      : null;
  const sourceId = region === null ? null : textOf(region['sourceId']);
  const firstSource = Array.isArray(report['sources'])
    ? (report['sources'].find((entry) => typeof entry === 'object' && entry !== null) as
        | Record<string, unknown>
        | undefined)
    : undefined;
  return {
    value: formatExitIp(value),
    region:
      region === null
        ? null
        : {
            country: textOf(region['country']),
            city: textOf(region['city']),
            sourceId: sourceId ?? 'unknown',
            approximate: true,
          },
    sourceId: sourceId ?? (firstSource === undefined ? null : textOf(firstSource['sourceId'])),
    target: firstSource === undefined ? null : textOf(firstSource['target']),
    fresh: report['fresh'] === true,
  };
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * Why an exit-IP report carries no address, or `null` when it does.
 *
 * The check answers `200` even when every probe failed, so a caller that only
 * inspects the status would report "checked" for a report with no IP.
 */
export function exitIpFailure(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return 'no exit-IP report';
  const report = value as Record<string, unknown>;
  if (typeof report['ip'] === 'string' && report['ip'] !== '') return null;
  const sources = Array.isArray(report['sources']) ? report['sources'] : [];
  const failed = sources
    .filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null)
    .filter((entry) => entry['status'] !== 'ok')
    .map((entry) => {
      const id = typeof entry['sourceId'] === 'string' ? entry['sourceId'] : 'source';
      const status = typeof entry['status'] === 'string' ? entry['status'] : 'failed';
      return `${id} ${status}`;
    });
  return failed.length === 0
    ? 'the exit-IP report carried no address'
    : `no source answered: ${failed.join(', ')}`;
}

/** Case-insensitive name filter; the returned rows are the ones that render. */
export function filterRows<T extends { readonly name: string }>(
  rows: readonly T[],
  filter: string,
): readonly T[] {
  const needle = filter.trim().toLowerCase();
  if (needle === '') return rows;
  return rows.filter((row) => row.name.toLowerCase().includes(needle));
}

/**
 * Index of `key` inside the rows that are actually on screen. Sorting or
 * filtering must not move the cursor to an unrelated row.
 */
export function focusIndex(
  visible: readonly { readonly key: string }[],
  key: string | null,
): number {
  if (key === null) return 0;
  const index = visible.findIndex((row) => row.key === key);
  return index < 0 ? 0 : index;
}

export function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.min(Math.max(0, Math.floor(index)), length - 1);
}

/** Selection is per view, so navigating never inherits another list's cursor. */
export type SelectionByView = Readonly<Record<ShellView, number>>;

export function emptySelection(): SelectionByView {
  return {
    overview: 0,
    profiles: 0,
    proxies: 0,
    connections: 0,
    logs: 0,
    activity: 0,
    system: 0,
  };
}

export function selectView(
  selection: SelectionByView,
  view: ShellView,
  index: number,
): SelectionByView {
  return { ...selection, [view]: Math.max(0, Math.floor(index)) };
}

/** An exit-IP report is only current while the active generation is unchanged. */
export interface ExitRegionRecord {
  readonly country: string | null;
  readonly city: string | null;
  /** The source that reported this place for this address. */
  readonly sourceId: string;
  readonly approximate: true;
}

export interface ExitIpRecord {
  readonly value: string;
  readonly checkedAt: string;
  readonly generationId: string | null;
  readonly revision: number;
  /**
   * What the check reported beyond the address. Optional so a record built by
   * older code stays valid; a missing region is "not reported", never guessed.
   */
  readonly region?: ExitRegionRecord | null;
  readonly sourceId?: string | null;
  readonly target?: string | null;
  /** The report's own freshness claim; a cached run is not this run. */
  readonly fresh?: boolean;
}

export function exitIpStale(
  record: ExitIpRecord | null,
  generationId: string | null,
  revision: number,
): boolean {
  if (record === null) return false;
  return record.generationId !== generationId || record.revision !== revision;
}
