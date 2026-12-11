/**
 * Production wiring for the radar.
 *
 * `docs/PITFALLS.md` opens with "an optional dependency that nothing wires fails
 * silently". The collector takes `fetch` as a parameter precisely so tests can
 * replace it — which is also the exact shape that lets production forget it. The
 * adapter below is therefore the only place that builds a real `CollectDeps`, and
 * `test/radar-collect.test.mjs` exercises it against a loopback server instead of
 * asserting the property exists.
 */

import type { CollectDeps, FetchLike } from './collect.js';
import type { LlmConfig, LlmDeps, LlmFetch } from './llm.js';
import { llmConfigFromEnv } from './llm.js';

export type RuntimeEnv = Readonly<Record<string, string | undefined>>;

const TIMEOUT_MS = 20_000;

const nodeFetch: FetchLike = async (url, init) => {
  const request: RequestInit = { headers: init.headers };
  if (init.signal !== undefined) request.signal = init.signal;
  const response = await fetch(url, request);
  return {
    ok: response.ok,
    status: response.status,
    text: () => response.text(),
  };
};

/** Token is optional: unauthenticated runs still work, at a lower rate limit. */
export function createCollectDeps(
  env: RuntimeEnv,
  now: () => Date = () => new Date(),
): CollectDeps {
  const token = (env['GITHUB_TOKEN'] ?? '').trim();
  return {
    fetch: nodeFetch,
    token: token === '' ? null : token,
    now,
    timeoutMs: TIMEOUT_MS,
  };
}

const llmFetch: LlmFetch = async (url, init) => {
  const request: RequestInit = {
    method: 'POST',
    headers: init.headers,
    body: init.body,
  };
  if (init.signal !== undefined) request.signal = init.signal;
  const response = await fetch(url, request);
  return {
    ok: response.ok,
    status: response.status,
    text: () => response.text(),
  };
};

/**
 * The only place the four RADAR_LLM variables are read for the real run.
 * Returns `null` config (layer off) together with deps so the caller cannot
 * half-wire the feature — the PITFALLS rule about optional dependencies.
 */
export function createLlmAssembly(
  env: RuntimeEnv,
): { readonly config: LlmConfig | null; readonly deps: LlmDeps } {
  return { config: llmConfigFromEnv(env), deps: { fetch: llmFetch } };
}
