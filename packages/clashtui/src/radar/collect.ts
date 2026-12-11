/**
 * Collection stage: turn each declared source into one `raw/<slug>.json`.
 *
 * This stage never calls a model and never decides what matters. It records what
 * the API actually answered, including the awkward answers:
 *
 *   - a renamed repository still returns 200 through GitHub's redirect, so the
 *     configured name is compared with the returned `full_name`;
 *   - a repository that has not published a release in months may still be under
 *     active development, so `pushed_at` is captured next to the releases;
 *   - a failed request is data too: `errors` is part of the file, never a reason
 *     to drop the source from the report.
 *
 * `fetch`, `now` and the timeout are injected so the tests can drive every one of
 * those cases without a network call.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type {
  RawCommit,
  RawRelease,
  RawSourceFile,
  SourceError,
  SourceSpec,
} from './types.js';

export interface FetchResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}

export interface FetchInit {
  readonly headers: Record<string, string>;
  readonly signal?: AbortSignal;
}

export type FetchLike = (url: string, init: FetchInit) => Promise<FetchResponse>;

export interface CollectDeps {
  readonly fetch: FetchLike;
  /** `null` means unauthenticated: GitHub still answers, with a lower limit. */
  readonly token: string | null;
  readonly now: () => Date;
  readonly timeoutMs: number;
}

export interface CollectOptions {
  /** Inclusive lower bound for commit collection; releases are filtered later. */
  readonly since: string;
  readonly outDir: string;
  /** Cap on watched paths per source, so one broad prefix cannot flood the feed. */
  readonly maxWatchPaths?: number;
}

const RELEASES_PER_PAGE = 50;
const COMMITS_PER_PATH = 30;
const DEFAULT_MAX_WATCH_PATHS = 3;

const API = 'https://api.github.com';

type JsonResult = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: SourceError };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' ? value : null;
}

function classifyStatus(status: number, body: string): SourceError {
  const message = body.trim().slice(0, 200) || `HTTP ${status}`;
  // GitHub answers both 403 and 429 when a rate limit is reached; the message
  // keeps them distinguishable in the report.
  if (status === 429 || status === 403) return { kind: 'ratelimit', message, status };
  return { kind: 'http', message, status };
}

async function requestJson(url: string, deps: CollectDeps): Promise<JsonResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs);
  try {
    const headers: Record<string, string> = {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'clashtui-ecosystem-radar',
    };
    if (deps.token !== null) headers['authorization'] = `Bearer ${deps.token}`;

    const response = await deps.fetch(url, { headers, signal: controller.signal });
    const body = await response.text();
    if (!response.ok) return { ok: false, error: classifyStatus(response.status, body) };
    try {
      return { ok: true, value: JSON.parse(body) };
    } catch {
      return {
        ok: false,
        error: { kind: 'parse', message: `invalid JSON from ${url}`, status: response.status },
      };
    }
  } catch (error) {
    const aborted = error instanceof Error && error.name === 'AbortError';
    return {
      ok: false,
      error: aborted
        ? { kind: 'timeout', message: `no answer within ${deps.timeoutMs}ms`, status: null }
        : {
            kind: 'network',
            message: error instanceof Error ? error.message : String(error),
            status: null,
          },
    };
  } finally {
    clearTimeout(timer);
  }
}

function toRelease(value: unknown): RawRelease | null {
  if (!isRecord(value)) return null;
  const tag = stringField(value, 'tag_name');
  const url = stringField(value, 'html_url');
  const publishedAt = stringField(value, 'published_at') ?? stringField(value, 'created_at');
  if (tag === null || url === null || publishedAt === null) return null;
  const body = stringField(value, 'body') ?? '';
  return {
    tag,
    name: stringField(value, 'name') ?? tag,
    publishedAt,
    url,
    // The whole body, verbatim: `raw` is the evidence the digest and the
    // citation check read back, so truncating here would make a later excerpt
    // unverifiable and would hide whatever the cut removed.
    body,
    prerelease: value['prerelease'] === true,
  };
}

function toCommit(value: unknown): RawCommit | null {
  if (!isRecord(value)) return null;
  const sha = stringField(value, 'sha');
  const url = stringField(value, 'html_url');
  const commit = value['commit'];
  if (sha === null || url === null || !isRecord(commit)) return null;
  const message = stringField(commit, 'message');
  const committer = commit['committer'];
  const committedAt = isRecord(committer) ? stringField(committer, 'date') : null;
  if (message === null || committedAt === null) return null;
  // The full message, body included: the digest decides how much of it to
  // show, and that decision must never be baked into the evidence.
  return { sha, message, committedAt, url };
}

function isStale(pushedAt: string | null, spec: SourceSpec, now: Date): boolean {
  if (pushedAt === null) return false;
  const pushed = Date.parse(pushedAt);
  if (Number.isNaN(pushed)) return false;
  return (now.getTime() - pushed) / 86_400_000 > spec.staleAfterDays;
}

function repoUrl(repo: string, suffix: string): string {
  return `${API}/repos/${repo}${suffix}`;
}

/**
 * Collect one source. Never throws: every failure lands in `errors` so the digest
 * can report "this source could not be read" instead of silently having one entry
 * fewer.
 */
export async function collectSource(
  spec: SourceSpec,
  deps: CollectDeps,
  options: Pick<CollectOptions, 'since' | 'maxWatchPaths'>,
): Promise<RawSourceFile> {
  const errors: SourceError[] = [];
  const fetchedAt = deps.now().toISOString();

  let fullName: string | null = null;
  let archived: boolean | null = null;
  let pushedAt: string | null = null;

  const meta = await requestJson(repoUrl(spec.repo, ''), deps);
  if (meta.ok && isRecord(meta.value)) {
    fullName = stringField(meta.value, 'full_name');
    archived = meta.value['archived'] === true;
    pushedAt = stringField(meta.value, 'pushed_at');
  } else if (!meta.ok) {
    errors.push(meta.error);
  }

  const releases: RawRelease[] = [];
  const releaseAnswer = await requestJson(
    repoUrl(spec.repo, `/releases?per_page=${RELEASES_PER_PAGE}`),
    deps,
  );
  if (releaseAnswer.ok && Array.isArray(releaseAnswer.value)) {
    for (const raw of releaseAnswer.value) {
      const release = toRelease(raw);
      if (release !== null) releases.push(release);
    }
  } else if (!releaseAnswer.ok) {
    errors.push(releaseAnswer.error);
  }

  const commits: RawCommit[] = [];
  const seen = new Set<string>();
  const paths = spec.watchPaths.slice(0, options.maxWatchPaths ?? DEFAULT_MAX_WATCH_PATHS);
  for (const path of paths) {
    const query = `?path=${encodeURIComponent(path)}&since=${encodeURIComponent(options.since)}&per_page=${COMMITS_PER_PATH}`;
    const answer = await requestJson(repoUrl(spec.repo, `/commits${query}`), deps);
    if (!answer.ok) {
      errors.push(answer.error);
      continue;
    }
    if (!Array.isArray(answer.value)) continue;
    for (const raw of answer.value) {
      const commit = toCommit(raw);
      if (commit === null || seen.has(commit.sha)) continue;
      seen.add(commit.sha);
      commits.push(commit);
    }
  }

  const renamed =
    fullName !== null && fullName.toLowerCase() !== spec.repo.toLowerCase();

  return {
    spec,
    fetchedAt,
    fullName,
    archived,
    pushedAt,
    renamed,
    stale: isStale(pushedAt, spec, deps.now()),
    releases,
    commits,
    errors,
  };
}

/** Serialize one collected source. Key order is fixed so reruns diff cleanly. */
export function renderRawSource(file: RawSourceFile): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** Collect every source and write `raw/<slug>.json` under `outDir`. */
export async function collectAll(
  specs: readonly SourceSpec[],
  deps: CollectDeps,
  options: CollectOptions,
): Promise<readonly RawSourceFile[]> {
  const rawDir = join(options.outDir, 'raw');
  await mkdir(rawDir, { recursive: true });
  const files: RawSourceFile[] = [];
  for (const spec of specs) {
    const file = await collectSource(spec, deps, options);
    files.push(file);
    await writeFile(join(rawDir, `${spec.slug}.json`), renderRawSource(file), 'utf8');
  }
  return files;
}
