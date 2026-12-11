/**
 * Summary-only `extensions/last-applied.yaml` (`extensions/snapshot.rs`).
 *
 * No config values, node servers, credentials or subscription URLs are stored:
 * time, optional profile name, status, switch confirmation and counts only.
 */

import { existsSync, statSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { writeAtomic } from '../config/atomic.js';
import type { ApplyStatus } from './deploy.js';
import type { SnapshotSettings } from './settings.js';

const HEADER =
  '# 最近一次配置应用摘要（只含状态与计数，不含配置内容；请勿手改）\n';

export interface LastAppliedCounts {
  readonly proxies: number;
  readonly proxyGroups: number;
  readonly rules: number;
  readonly proxyProviders: number;
  readonly ruleProviders: number;
}

export interface LastAppliedInput {
  readonly configRoot: string;
  readonly settings: SnapshotSettings;
  readonly profile?: string;
  readonly status: ApplyStatus;
  readonly switchConfirmed?: boolean;
  readonly counts?: LastAppliedCounts;
  readonly now?: Date;
}

/** Format milliseconds since the epoch as `YYYY-MM-DDTHH:MM:SSZ`. */
export function formatUtc(date: Date = new Date()): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function lastAppliedPath(configRoot: string): string {
  return join(configRoot, 'extensions', 'last-applied.yaml');
}

/**
 * Write the summary. A missing `extensions/` directory is a no-op (matching
 * the Rust writer), and failures are returned to the caller rather than
 * silently claiming success.
 */
export function writeLastApplied(input: LastAppliedInput): void {
  if (!input.settings.enabled) return;
  const directory = join(input.configRoot, 'extensions');
  let isDirectory = false;
  try {
    isDirectory = statSync(directory).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (!isDirectory) return;

  const body: Record<string, unknown> = {
    time: formatUtc(input.now ?? new Date()),
  };
  if (input.settings.includeProfile && input.profile !== undefined) {
    body['profile'] = input.profile;
  }
  body['status'] = input.status;
  if (input.switchConfirmed !== undefined) {
    body['switch_confirmed'] = input.switchConfirmed;
  }
  if (input.counts !== undefined) {
    body['counts'] = {
      proxies: input.counts.proxies,
      'proxy-groups': input.counts.proxyGroups,
      rules: input.counts.rules,
      'proxy-providers': input.counts.proxyProviders,
      'rule-providers': input.counts.ruleProviders,
    };
  }

  const content = `${HEADER}${stringify(body, { lineWidth: 0 })}`;
  const target = join(directory, 'last-applied.yaml');
  // Ensure the directory still exists, then replace privately and atomically.
  mkdirSync(directory, { recursive: true });
  writeAtomic(target, content, { mode: 0o600 });
}

/** True when a summary file already exists. */
export function hasLastApplied(configRoot: string): boolean {
  return existsSync(lastAppliedPath(configRoot));
}
