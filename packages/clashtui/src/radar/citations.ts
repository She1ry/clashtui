/**
 * Citation integrity: the report may only say what the collected data says.
 *
 * This is deliberately dumb — string comparisons, not a model judging itself.
 * Three rules follow from the repository's evidence requirement:
 *
 *   1. an entry survives only if its URL exists in the collected response *and*
 *      its excerpt is a literal slice of a collected field;
 *   2. an explanation that introduces a URL the collection never saw is dropped,
 *      while the excerpt it was attached to stays;
 *   3. an explanation must be anchored in the record it explains: it has to
 *      quote that record verbatim and may not assert a version, flag or number
 *      the record does not contain. A sentence that fails this is dropped, the
 *      entry keeps its raw text, and the drop is counted.
 *
 * Dropping is counted, never silently swallowed, because "the verifier removed
 * everything" is itself information a maintainer needs.
 */

import type { DigestEntry, RawSourceFile } from './types.js';

// Full-width punctuation ends a URL in Chinese prose; ASCII parens stay out too.
const URL_PATTERN = /https?:\/\/[^\s)\]<>"'）（，。、；：『』「」]+/g;

/** ASCII tokens that carry a fact: versions, numbers, flags, hashes, paths. */
const FACT_TOKEN = /[A-Za-z0-9][A-Za-z0-9._/-]*[0-9][A-Za-z0-9._/-]*/g;

/** How much of the source an explanation has to quote verbatim. */
const MIN_QUOTE = 8;

export interface CitationCorpus {
  /** Every URL value observed in the collected responses. */
  readonly urls: ReadonlySet<string>;
  /** Every string value, used for literal excerpt matching. */
  readonly texts: readonly string[];
  /**
   * The string fields of the record that carried each URL — a release, a commit.
   * An explanation may only lean on the record it is attached to, not on some
   * other source that happens to be in the same file.
   */
  readonly evidenceByUrl: ReadonlyMap<string, readonly string[]>;
}

interface Collected {
  readonly urls: Set<string>;
  readonly texts: string[];
}

function stringsOf(value: string): Collected {
  const urls = new Set<string>();
  for (const match of value.matchAll(URL_PATTERN)) urls.add(match[0]);
  return { urls, texts: [value] };
}

function merge(into: Collected, from: Collected): void {
  for (const url of from.urls) into.urls.add(url);
  for (const text of from.texts) into.texts.push(text);
}

function walk(value: unknown, urls: Set<string>, texts: string[], evidence: Map<string, string[]>): void {
  if (typeof value === 'string') {
    const own = stringsOf(value);
    for (const url of own.urls) urls.add(url);
    texts.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) walk(item, urls, texts, evidence);
    return;
  }
  if (typeof value !== 'object' || value === null) return;

  const own: Collected = { urls: new Set<string>(), texts: [] };
  for (const item of Object.values(value)) {
    if (typeof item === 'string') {
      merge(own, stringsOf(item));
      continue;
    }
    walk(item, urls, texts, evidence);
  }
  for (const url of own.urls) urls.add(url);
  for (const text of own.texts) texts.push(text);
  // A record's own fields are the evidence for the URLs it carries; nested
  // records register their own, so a file never becomes evidence for all of it.
  for (const url of own.urls) {
    const known = evidence.get(url);
    if (known === undefined) evidence.set(url, [...own.texts]);
    else for (const text of own.texts) known.push(text);
  }
}

/** Build the only evidence base an explanation is allowed to cite. */
export function buildCorpus(raw: readonly RawSourceFile[]): CitationCorpus {
  const urls = new Set<string>();
  const texts: string[] = [];
  const evidence = new Map<string, string[]>();
  for (const file of raw) walk(file, urls, texts, evidence);
  return { urls, texts, evidenceByUrl: evidence };
}

function excerptIsVerifiable(excerpt: string, corpus: CitationCorpus): boolean {
  if (excerpt.trim().length === 0) return false;
  return corpus.texts.some((text) => text.includes(excerpt));
}

export interface VerifyResult {
  readonly entries: readonly DigestEntry[];
  readonly dropped: number;
}

/**
 * Drop entries whose URL or excerpt cannot be found in the collection.
 * The dropped count is returned so the issue can report it.
 */
export function verifyEntries(
  entries: readonly DigestEntry[],
  corpus: CitationCorpus,
): VerifyResult {
  const kept: DigestEntry[] = [];
  let dropped = 0;
  for (const entry of entries) {
    if (!corpus.urls.has(entry.url) || !excerptIsVerifiable(entry.excerpt, corpus)) {
      dropped += 1;
      continue;
    }
    kept.push(entry);
  }
  return { entries: kept, dropped };
}

export type ExplanationRejection = 'uncollected_link' | 'ungrounded_fact' | 'no_verbatim_quote';

export interface ExplanationCheck {
  readonly explanation: string | null;
  /** Why it was dropped; `null` when the sentence survived. */
  readonly rejection: ExplanationRejection | null;
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ');
}

/** True when the sentence quotes at least `MIN_QUOTE` characters of the record. */
function quotesEvidence(sentence: string, evidence: string): boolean {
  const normalized = normalize(sentence);
  if (normalized.length < MIN_QUOTE) return false;
  for (let start = 0; start + MIN_QUOTE <= normalized.length; start += 1) {
    if (evidence.includes(normalized.slice(start, start + MIN_QUOTE))) return true;
  }
  return false;
}

/**
 * Decide whether one model-written sentence may stand next to a collected record.
 *
 * A link the collection never saw, a version or number the record does not
 * contain, or a sentence with no verbatim anchor in the record all mean the same
 * thing: the sentence says something the evidence cannot support.
 */
export function checkExplanation(
  explanation: string,
  evidence: readonly string[],
  corpus: CitationCorpus,
): ExplanationCheck {
  const trimmed = explanation.trim();
  if (trimmed.length === 0) return { explanation: null, rejection: null };

  for (const url of trimmed.match(URL_PATTERN) ?? []) {
    if (!corpus.urls.has(url)) return { explanation: null, rejection: 'uncollected_link' };
  }

  const haystack = evidence.join('\n').toLowerCase();
  for (const token of trimmed.match(FACT_TOKEN) ?? []) {
    if (!haystack.includes(token.toLowerCase())) {
      return { explanation: null, rejection: 'ungrounded_fact' };
    }
  }

  if (!quotesEvidence(trimmed, normalize(evidence.join('\n')))) {
    return { explanation: null, rejection: 'no_verbatim_quote' };
  }

  return { explanation: trimmed, rejection: null };
}

/** Keep an explanation only when the record it explains can carry it. */
export function scrubExplanation(
  explanation: string,
  evidence: readonly string[],
  corpus: CitationCorpus,
): string | null {
  return checkExplanation(explanation, evidence, corpus).explanation;
}

export interface DroppedExplanation {
  readonly id: string;
  readonly reason: ExplanationRejection;
}

export interface ExplanationResult {
  readonly entries: readonly DigestEntry[];
  /** Explanations the model produced that the evidence could not carry. */
  readonly dropped: readonly DroppedExplanation[];
}

/** Attach model-written explanations, dropping every sentence the evidence cannot carry. */
export function withExplanations(
  entries: readonly DigestEntry[],
  explanations: ReadonlyMap<string, string>,
  corpus: CitationCorpus,
): ExplanationResult {
  const dropped: DroppedExplanation[] = [];
  const explained = entries.map((entry) => {
    const candidate = explanations.get(entry.id);
    if (candidate === undefined) return entry;
    const evidence = corpus.evidenceByUrl.get(entry.url) ?? [];
    const check = checkExplanation(candidate, evidence, corpus);
    if (check.rejection !== null) {
      dropped.push({ id: entry.id, reason: check.rejection });
      return { ...entry, explanation: null };
    }
    return { ...entry, explanation: check.explanation };
  });
  return { entries: explained, dropped };
}
