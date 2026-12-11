/**
 * Monthly ecosystem radar: collection, digest rendering and citation checks.
 *
 * Kept separate from the product surface: nothing here is imported by the CLI,
 * the TUI or the daemon, and a failure in this module can never change how
 * clashtui manages an instance.
 */

export * from './types.js';
export { SOURCES } from './sources.js';
export { collectAll, collectSource, renderRawSource } from './collect.js';
export type { CollectDeps, CollectOptions, FetchLike, FetchResponse } from './collect.js';
export { createCollectDeps, createLlmAssembly } from './production.js';
export type { RuntimeEnv } from './production.js';
export { explainEntries, llmConfigFromEnv } from './llm.js';
export type { LlmConfig, LlmDeps, LlmFetch, LlmOutcome, LlmStatus } from './llm.js';
export {
  buildDigest,
  entryHash,
  monthWindow,
  parsePriorDigest,
  renderDigest,
} from './digest.js';
export type { BuildDigestInput, CarryOver } from './digest.js';
export {
  buildCorpus,
  checkExplanation,
  scrubExplanation,
  verifyEntries,
  withExplanations,
} from './citations.js';
export type {
  CitationCorpus,
  DroppedExplanation,
  ExplanationCheck,
  ExplanationRejection,
  ExplanationResult,
  VerifyResult,
} from './citations.js';
