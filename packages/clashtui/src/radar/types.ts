/**
 * Data model for the monthly ecosystem radar.
 *
 * Types are intentionally plain data: collection writes them to JSON, the digest
 * reads them back, and the tests build them by hand. Nothing here performs I/O,
 * so a fixture is just a value.
 *
 * `exactOptionalPropertyTypes` is on for this package, so optional information is
 * modelled as `T | null` instead of `?: T` wherever a caller might have to say
 * "the request ran and the answer was absent".
 */

/** One entry of the declared source list (`sources.ts`). */
export interface SourceSpec {
  /** Stable short name; also the `raw/<slug>.json` file name. */
  readonly slug: string;
  /** Configured `owner/name`. A mismatch with the API answer is a rename. */
  readonly repo: string;
  /** Why this source is worth a monthly look. Kept in the repo, not in a chat. */
  readonly why: string;
  /** Lower-case words that make an upstream change relevant to clashtui. */
  readonly keywords: readonly string[];
  /** Repository paths whose commits are collected in addition to releases. */
  readonly watchPaths: readonly string[];
  /** Maximum entries rendered for this source per month. */
  readonly quota: number;
  /** Days without a push after which the source is reported as stale. */
  readonly staleAfterDays: number;
}

export interface RawRelease {
  readonly tag: string;
  readonly name: string;
  readonly publishedAt: string;
  readonly url: string;
  readonly body: string;
  readonly prerelease: boolean;
}

export interface RawCommit {
  readonly sha: string;
  readonly message: string;
  readonly committedAt: string;
  readonly url: string;
}

export type SourceErrorKind = 'http' | 'timeout' | 'ratelimit' | 'network' | 'parse';

export interface SourceError {
  readonly kind: SourceErrorKind;
  readonly message: string;
  /** HTTP status when the failure came from a response. */
  readonly status: number | null;
}

/**
 * One source as it was actually observed. `renamed`/`stale`/`archived` are
 * recorded rather than thrown: a renamed repository is still collectable through
 * GitHub's redirect, and the digest must say so instead of treating a 200 as
 * proof that the configured identity still exists.
 */
export interface RawSourceFile {
  readonly spec: SourceSpec;
  readonly fetchedAt: string;
  readonly fullName: string | null;
  readonly archived: boolean | null;
  readonly pushedAt: string | null;
  readonly renamed: boolean;
  readonly stale: boolean;
  readonly releases: readonly RawRelease[];
  readonly commits: readonly RawCommit[];
  readonly errors: readonly SourceError[];
}

/** Natural-month report window, half-open: `start <= t < end`. */
export interface Window {
  /** `YYYY-MM`. */
  readonly id: string;
  readonly start: string;
  readonly end: string;
}

export type SourceStatusKind = 'ok' | 'renamed' | 'stale' | 'archived' | 'unavailable';

export interface SourceStatus {
  readonly slug: string;
  readonly repo: string;
  readonly fullName: string | null;
  readonly kind: SourceStatusKind;
  readonly detail: string;
  readonly pushedAt: string | null;
  readonly archived: boolean;
  /** Candidates that matched this source's keywords inside the window. */
  readonly matched: number;
  /** Entries actually rendered for this source. */
  readonly shown: number;
  /** Matched but not rendered because the source quota was reached. */
  readonly truncated: number;
}

export type DigestEntryKind = 'release' | 'commit';

export interface DigestEntry {
  /** `R-YYYY-MM-<hash>`; derived from content so a rerun keeps it. */
  readonly id: string;
  readonly slug: string;
  readonly kind: DigestEntryKind;
  readonly title: string;
  readonly url: string;
  /** Literal substring of the collected body: never paraphrased. */
  readonly excerpt: string;
  readonly publishedAt: string;
  /** Keywords that matched. Both releases and commits must match at least one. */
  readonly matched: readonly string[];
  /** Model-written sentence, already cleared of unverifiable links. */
  readonly explanation: string | null;
  /** Id of the earlier issue that already reported this same item. */
  readonly carriedFrom: string | null;
  /** True when a human-written review line exists and the excerpt changed. */
  readonly changed: boolean;
}

export interface DigestStats {
  readonly candidates: number;
  readonly matched: number;
  readonly shown: number;
  readonly truncated: number;
  readonly droppedCitations: number;
  /** Model sentences the evidence could not carry; the entries keep their raw text. */
  readonly droppedExplanations: number;
  readonly llm: 'off' | 'used' | 'unavailable';
}

export interface Digest {
  readonly month: string;
  readonly generatedAt: string;
  readonly window: Window;
  readonly sources: readonly SourceStatus[];
  readonly entries: readonly DigestEntry[];
  readonly stats: DigestStats;
}

/** Human review lines recovered from a previously written issue. */
export interface PriorReview {
  readonly id: string;
  readonly marks: readonly string[];
  readonly excerpt: string | null;
}
