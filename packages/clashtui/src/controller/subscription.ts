/**
 * Subscription downloader (`restful::download::fetch_bytes`).
 *
 * Manual redirects, explicit status checks, a hard 32 MiB body cap, Basic
 * auth from URL userinfo, and no Authorization forwarding across origins.
 * Environment proxy variables are never consulted; `withProxy` uses the
 * configured explicit proxy instead.
 */

import { HttpError, requestRaw } from './http.js';

const MAX_BYTES = 32 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const DEFAULT_TIMEOUT_MS = 5_000;

export interface SubscriptionOptions {
  readonly url: string;
  readonly withProxy?: boolean;
  readonly proxyAddr?: string;
  readonly userAgent?: string;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}

/** Quota/expiry from `subscription-userinfo`; `null` means unknown. */
export interface SubscriptionQuota {
  readonly usedBytes: number | null;
  readonly totalBytes: number | null;
  readonly expiresAt: string | null;
}

/** HTTP metadata retained alongside a successful fetch. */
export interface SubscriptionMetadata {
  readonly statusCode: number;
  /** Final URL after redirects; contains credentials — never log it. */
  readonly finalUrl: string;
  readonly contentType: string | null;
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly quota: SubscriptionQuota | null;
  readonly fetchedAt: string;
}

/** Typed subscription failure classes (no full URL in messages). */
export type SubscriptionFailureKind =
  | 'invalid_url'
  | 'unsupported_scheme'
  | 'proxy_missing'
  | 'http_status'
  | 'redirect'
  | 'timeout'
  | 'too_large'
  | 'network';

export class SubscriptionError extends HttpError {
  readonly kind: SubscriptionFailureKind;

  constructor(
    kind: SubscriptionFailureKind,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'SubscriptionError';
    this.kind = kind;
  }
}

export interface DetailedSubscriptionOptions extends SubscriptionOptions {
  readonly now?: () => Date;
}

export interface StrippedUrl {
  readonly url: string;
  readonly authorization: string | undefined;
}

/** Move URL userinfo into a Basic Authorization header. */
export function stripUserinfo(url: string): StrippedUrl {
  const schemeEnd = url.indexOf('://');
  if (schemeEnd === -1) return { url, authorization: undefined };
  const rest = url.slice(schemeEnd + 3);
  const at = rest.indexOf('@');
  const slash = rest.indexOf('/');
  const inAuthority = at !== -1 && (slash === -1 || at < slash);
  if (!inAuthority) return { url, authorization: undefined };

  const userinfo = rest.slice(0, at);
  const authValue = userinfo.includes(':') ? userinfo : `${userinfo}:`;
  return {
    url: url.slice(0, schemeEnd + 3) + rest.slice(at + 1),
    authorization: `Basic ${Buffer.from(authValue, 'utf8').toString('base64')}`,
  };
}

function origin(url: URL): string {
  const port = url.port === '' ? (url.protocol === 'https:' ? '443' : '80') : url.port;
  return `${url.protocol}//${url.hostname}:${port}`;
}

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const value = headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function classifyFailure(message: string): SubscriptionFailureKind {
  if (/exceeds the safety limit|maxBytes|too large/i.test(message)) return 'too_large';
  if (/timed out|timeout|ETIMEDOUT/i.test(message)) return 'timeout';
  if (/bad URL|invalid URL/i.test(message)) return 'invalid_url';
  if (/unsupported subscription scheme/.test(message)) return 'unsupported_scheme';
  if (/proxy requested but no proxy address/.test(message)) return 'proxy_missing';
  if (/too many redirects|redirect|Location/i.test(message)) return 'redirect';
  if (/^HTTP \d{3} from/.test(message) || /^HTTP \d{3} without/.test(message)) {
    return 'http_status';
  }
  return 'network';
}

function asSubscriptionError(
  error: unknown,
  fallbackKind: SubscriptionFailureKind,
): SubscriptionError {
  if (error instanceof SubscriptionError) return error;
  const message = messageOf(error);
  const kind =
    error instanceof HttpError ? classifyFailure(message) : fallbackKind;
  return new SubscriptionError(kind, message, { cause: error });
}

function headerString(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | null {
  const raw = headers[name.toLowerCase()];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function quotaNumber(
  fields: ReadonlyMap<string, string>,
  name: string,
): number | null {
  const raw = fields.get(name);
  if (raw === undefined || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * Parse the de-facto `subscription-userinfo` header:
 *
 *   upload=123; download=456; total=100000; expire=1735689600
 *
 * Any missing/invalid field stays `null` (unknown). Missing metadata is never
 * parsed as zero usage, unlimited quota or an expired subscription.
 */
export function parseSubscriptionUserinfo(
  header: string | undefined | null,
): SubscriptionQuota | null {
  if (header === undefined || header === null) return null;
  const fields = new Map<string, string>();
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim().toLowerCase();
    const value = part.slice(index + 1).trim();
    if (key !== '' && !fields.has(key)) fields.set(key, value);
  }
  const upload = quotaNumber(fields, 'upload');
  const download = quotaNumber(fields, 'download');
  const total = quotaNumber(fields, 'total');
  const expire = quotaNumber(fields, 'expire');

  let usedBytes: number | null = null;
  if (upload !== null && download !== null) {
    const sum = upload + download;
    usedBytes = Number.isSafeInteger(sum) ? sum : null;
  }
  let expiresAt: string | null = null;
  if (expire !== null && expire > 0) {
    const date = new Date(expire * 1000);
    if (!Number.isNaN(date.getTime())) expiresAt = date.toISOString();
  }
  if (usedBytes === null && total === null && expiresAt === null) return null;
  return { usedBytes, totalBytes: total, expiresAt };
}

/**
 * Download a subscription and retain the metadata needed for a profile record.
 *
 * Failure classes are typed; messages stay host-only (never the full URL or
 * credentials), matching the existing downloader contract.
 */
export async function fetchSubscriptionDetailed(
  options: DetailedSubscriptionOptions,
): Promise<{ readonly body: Buffer; readonly metadata: SubscriptionMetadata }> {
  try {
    return await fetchDetailedUnsafe(options);
  } catch (error) {
    throw asSubscriptionError(error, 'network');
  }
}

async function fetchDetailedUnsafe(
  options: DetailedSubscriptionOptions,
): Promise<{ readonly body: Buffer; readonly metadata: SubscriptionMetadata }> {
  if (options.withProxy === true && options.proxyAddr === undefined) {
    throw new HttpError('proxy requested but no proxy address is configured');
  }

  const stripped = stripUserinfo(options.url);
  let current: URL;
  try {
    current = new URL(stripped.url);
  } catch (error) {
    throw new HttpError(`bad URL: ${String(error)}`, { cause: error });
  }
  if (current.protocol !== 'http:' && current.protocol !== 'https:') {
    throw new HttpError(
      `unsupported subscription scheme '${current.protocol.replace(':', '')}'`,
    );
  }
  let authorization = stripped.authorization;
  const userAgent = options.userAgent ?? 'clash.meta';
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_BYTES;

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const headers: Record<string, string> = { 'User-Agent': userAgent };
    if (authorization !== undefined) {
      headers['Authorization'] = authorization;
    }

    const response = await requestRaw({
      url: current.href,
      method: 'GET',
      headers,
      timeoutMs,
      maxBytes,
      maxBytesMessage: 'downloaded profile exceeds the safety limit',
      ...(options.withProxy === true && options.proxyAddr !== undefined
        ? { proxy: options.proxyAddr }
        : {}),
    });

    if (response.statusCode >= 300 && response.statusCode < 400) {
      const location = headerValue(response.headers, 'location');
      if (location === undefined) {
        throw new HttpError(
          `HTTP ${response.statusCode} without Location from ${current.hostname}`,
        );
      }
      let next: URL;
      try {
        next = new URL(location, current);
      } catch (error) {
        throw new HttpError(`invalid redirect location: ${String(error)}`, {
          cause: error,
        });
      }
      if (next.protocol !== 'http:' && next.protocol !== 'https:') {
        throw new HttpError('redirect to a non-HTTP scheme');
      }
      if (origin(next) !== origin(current)) {
        authorization = undefined;
      }
      current = next;
      continue;
    }

    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw new HttpError(
        `HTTP ${response.statusCode} from ${current.hostname}`,
      );
    }
    return {
      body: response.body,
      metadata: {
        statusCode: response.statusCode,
        finalUrl: current.href,
        contentType: headerString(response.headers, 'content-type'),
        etag: headerString(response.headers, 'etag'),
        lastModified: headerString(response.headers, 'last-modified'),
        quota: parseSubscriptionUserinfo(
          headerString(response.headers, 'subscription-userinfo'),
        ),
        fetchedAt: (options.now ?? (() => new Date()))().toISOString(),
      },
    };
  }

  throw new SubscriptionError('redirect', 'too many redirects');
}

/** Download a subscription body, following redirects manually. */
export async function fetchSubscription(
  options: SubscriptionOptions,
): Promise<Buffer> {
  return (await fetchSubscriptionDetailed(options)).body;
}
