/**
 * Optional model layer for the radar digest.
 *
 * This module is deliberately isolated: the report must be complete without it,
 * so every failure path ends in `unavailable`, never in a thrown error. The
 * layer proposes sentences; it never decides what is in the report. Whatever it
 * returns still passes through the citation scrub in `citations.ts`, so a model
 * that invents a link loses only its own sentence, not the underlying fact.
 */

import type { DigestEntry } from './types.js';
import type { RuntimeEnv } from './production.js';

export interface LlmConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
}

export interface LlmFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}

export interface LlmFetchInit {
  readonly headers: Record<string, string>;
  readonly body: string;
  readonly signal?: AbortSignal;
}

export type LlmFetch = (url: string, init: LlmFetchInit) => Promise<LlmFetchResponse>;

export interface LlmDeps {
  readonly fetch: LlmFetch;
  readonly timeoutMs?: number;
}

export type LlmStatus = 'off' | 'used' | 'unavailable';

export interface LlmOutcome {
  readonly llm: LlmStatus;
  readonly explanations: ReadonlyMap<string, string>;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_ITEMS = 20;

function isSet(value: string | undefined): value is string {
  return value !== undefined && value.trim() !== '';
}

/**
 * Reads the four RADAR_LLM variables. Anything missing or `RADAR_LLM` not set
 * to `1` means the layer is off — that is the normal state, not an error.
 */
export function llmConfigFromEnv(env: RuntimeEnv): LlmConfig | null {
  if (env['RADAR_LLM'] !== '1') return null;
  const baseUrl = env['RADAR_LLM_BASE_URL'];
  const apiKey = env['RADAR_LLM_API_KEY'];
  const model = env['RADAR_LLM_MODEL'];
  if (!isSet(baseUrl) || !isSet(apiKey) || !isSet(model)) return null;
  return { baseUrl: baseUrl.trim(), apiKey: apiKey.trim(), model: model.trim() };
}

const SYSTEM_PROMPT = [
  '你是生态月报的解释器。你只会收到若干条目，每条有 id、title、url、excerpt。',
  '为每条写一句不超过 60 字的中文解释，说明它为什么可能与 clashtui 相关。',
  '解释只能基于收到的 excerpt：必须逐字引用 excerpt 中至少 8 个字符的片段；',
  '不得提及 excerpt 里没有的链接、版本号或数字；不得新增链接。',
  '只输出 JSON 对象：{"<id>": "<解释>", ...}。写不出依据的条目直接省略该键。',
].join('\n');

function promptFor(entries: readonly DigestEntry[]): string {
  return JSON.stringify(
    entries.map((entry) => ({
      id: entry.id,
      title: entry.title,
      url: entry.url,
      excerpt: entry.excerpt,
    })),
  );
}

function parseExplanations(content: string): ReadonlyMap<string, string> {
  const stripped = content
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped);
  } catch {
    return new Map();
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return new Map();
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== 'string') continue;
    const sentence = value.trim();
    if (sentence.length > 0) out.set(key, sentence);
  }
  return out;
}

/**
 * One OpenAI-compatible `chat/completions` call for the whole month. Never
 * throws: a non-2xx answer, a timeout, or an unparseable body all mean the
 * month ships without explanations instead.
 */
export async function explainEntries(
  config: LlmConfig | null,
  entries: readonly DigestEntry[],
  deps: LlmDeps,
): Promise<LlmOutcome> {
  if (config === null) return { llm: 'off', explanations: new Map() };
  const pending = entries.filter((entry) => entry.explanation === null).slice(0, MAX_ITEMS);
  if (pending.length === 0) return { llm: 'used', explanations: new Map() };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const url = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const response = await deps.fetch(url, {
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: promptFor(pending) },
        ],
      }),
      signal: controller.signal,
    });
    if (!response.ok) return { llm: 'unavailable', explanations: new Map() };
    const body = await response.text();
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      return { llm: 'unavailable', explanations: new Map() };
    }
    const content = extractContent(json);
    if (content === null) return { llm: 'unavailable', explanations: new Map() };
    return { llm: 'used', explanations: parseExplanations(content) };
  } catch {
    return { llm: 'unavailable', explanations: new Map() };
  } finally {
    clearTimeout(timer);
  }
}

function extractContent(json: unknown): string | null {
  if (typeof json !== 'object' || json === null) return null;
  const choices = (json as Record<string, unknown>)['choices'];
  if (!Array.isArray(choices)) return null;
  const first = choices[0];
  if (typeof first !== 'object' || first === null) return null;
  const message = (first as Record<string, unknown>)['message'];
  if (typeof message !== 'object' || message === null) return null;
  const content = (message as Record<string, unknown>)['content'];
  return typeof content === 'string' ? content : null;
}
