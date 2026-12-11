/**
 * Proxy exit-IP check (design §6.3).
 *
 * The check goes through the explicit proxy, queries independent sources and
 * only reports an address when the evidence agrees. A direct result is labelled
 * as direct: it never claims to prove the proxy exit. Failures and invalid
 * bodies keep `ip: null`.
 */

import { isIP } from 'node:net';

import { requestRaw, type RawResponse } from '../controller/http.js';

export interface ExitIpSource {
  readonly id: string;
  readonly url: string;
}

export const DEFAULT_EXIT_IP_SOURCES: readonly ExitIpSource[] = [
  { id: 'ipify', url: 'https://api.ipify.org?format=json' },
  { id: 'ifconfig', url: 'https://ifconfig.co/json' },
];

export type ExitIpStatus = 'ok' | 'invalid_body' | 'request_failed' | 'timeout';

/**
 * Where the exit appears to be, and which source said so.
 *
 * It is only ever built from the body that produced the address: a region from
 * another source, another address, or a node name is not evidence and is never
 * merged in. `approximate` is always true — IP geolocation is a guess about a
 * network, not a fact about a place.
 */
export interface ExitIpRegion {
  readonly country: string | null;
  readonly countryCode: string | null;
  readonly region: string | null;
  readonly city: string | null;
  /** The source id whose body carried this region. */
  readonly sourceId: string;
  readonly approximate: true;
}

/**
 * Four different answers, kept apart on purpose:
 *
 * - `reported` — one address, and its source returned a region for it;
 * - `not_reported` — the address is known, the source reported no region;
 * - `disagreeing` — sources returned different addresses, so no single region
 *   can be attached to “the” exit;
 * - `source_failed` — no source produced a usable address at all.
 */
export type ExitIpRegionStatus =
  | 'reported'
  | 'not_reported'
  | 'disagreeing'
  | 'source_failed';

export interface ExitIpSourceResult {
  readonly sourceId: string;
  readonly url: string;
  /** The host actually queried, so a review can see what was measured. */
  readonly target: string;
  readonly status: ExitIpStatus;
  readonly ip: string | null;
  readonly family: 4 | 6 | null;
  readonly error: string | null;
  /** When this source was asked; every source in one run shares the instant. */
  readonly checkedAt: string;
  /** Only when this body's own fields tie a region to this body's address. */
  readonly region: ExitIpRegion | null;
  readonly regionStatus: 'reported' | 'not_reported' | 'unassociated' | 'source_failed';
}

export interface ExitIpReport {
  readonly checkedAt: string;
  readonly proxyAddr: string | null;
  readonly transport: 'proxy' | 'direct';
  /** Direct checks are a control, never proof of the proxy exit. */
  readonly provesProxyExit: boolean;
  /** `null` when fewer than two sources succeeded. */
  readonly consistent: boolean | null;
  readonly ip: string | null;
  readonly family: 4 | 6 | null;
  readonly sources: readonly ExitIpSourceResult[];
  /** Present only for the single address every successful source agreed on. */
  readonly region: ExitIpRegion | null;
  readonly regionStatus: ExitIpRegionStatus;
  /** True when this run bypassed the cache and actually asked the sources. */
  readonly fresh: boolean;
  readonly cached: boolean;
  readonly ageMs: number;
}

export class ExitIpError extends Error {
  readonly code: 'proxy_missing' | 'invalid_source';
  constructor(code: ExitIpError['code'], message: string) {
    super(message);
    this.name = 'ExitIpError';
    this.code = code;
  }
}

export interface ExitIpDeps {
  readonly request?: (request: {
    url: string;
    method: string;
    headers?: Readonly<Record<string, string>>;
    timeoutMs?: number;
    maxBytes?: number;
    proxy?: string;
  }) => Promise<RawResponse>;
  readonly now?: () => Date;
  readonly ttlMs?: number;
  readonly sources?: readonly ExitIpSource[];
}

interface CacheEntry {
  readonly key: string;
  readonly at: number;
  readonly report: ExitIpReport;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isTimeout(error: unknown): boolean {
  return /timed?\s*out|timeout/i.test(messageOf(error));
}

const IP_FIELDS = ['ip', 'query', 'address', 'ip_address', 'ipAddress'] as const;
const COUNTRY_FIELDS = ['country', 'country_name'] as const;
const COUNTRY_CODE_FIELDS = ['country_iso', 'country_code', 'countryCode'] as const;
const REGION_FIELDS = ['region_name', 'region'] as const;
const CITY_FIELDS = ['city', 'city_name'] as const;

function textField(record: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return null;
}

interface ParsedBody {
  readonly ip: string | null;
  /** Region from this same body, only when it can be tied to that body's ip. */
  readonly region: Omit<ExitIpRegion, 'sourceId'> | null;
  readonly regionStatus: 'reported' | 'not_reported' | 'unassociated';
}

/**
 * One response → one address and, only if the body ties them together, one
 * region.
 *
 * A body that carries several different addresses is ambiguous: its region
 * could describe either of them, so neither the region nor the address is used.
 * A body that describes a place but no address cannot be associated with an IP
 * at all, and its place is dropped rather than guessed at.
 */
function parseBody(body: string): ParsedBody | null {
  const text = body.trim();
  if (text.length === 0 || text.length > 4_096) return null;
  let value: unknown = null;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    // Plain-text services return just the address.
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    const found = new Set<string>();
    for (const key of IP_FIELDS) {
      const candidate = record[key];
      if (typeof candidate === 'string' && isIP(candidate.trim()) !== 0) {
        found.add(candidate.trim());
      }
    }
    const country = textField(record, COUNTRY_FIELDS);
    const countryCode = textField(record, COUNTRY_CODE_FIELDS);
    const regionName = textField(record, REGION_FIELDS);
    const city = textField(record, CITY_FIELDS);
    const hasRegion = country !== null || countryCode !== null || regionName !== null || city !== null;
    if (found.size > 99) return { ip: null, region: null, regionStatus: 'unassociated' };
    const ip = found.size === 1 ? ([...found][0] as string) : null;
    if (!hasRegion) return { ip, region: null, regionStatus: 'not_reported' };
    if (ip === null) return { ip: null, region: null, regionStatus: 'unassociated' };
    return {
      ip,
      region: { country, countryCode, region: regionName, city, approximate: true },
      regionStatus: 'reported',
    };
  }
  if (/^[0-9a-fA-F:.]+$/.test(text) && isIP(text) !== 0) {
    return { ip: text, region: null, regionStatus: 'not_reported' };
  }
  return null;
}

function targetOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export class ExitIpService {
  private readonly deps: ExitIpDeps;
  private cache: CacheEntry | null = null;

  constructor(deps: ExitIpDeps = {}) {
    this.deps = deps;
  }

  private now(): Date {
    return this.deps.now === undefined ? new Date() : this.deps.now();
  }

  getCached(proxyAddr?: string): ExitIpReport | null {
    const ttl = this.deps.ttlMs ?? 300_000;
    if (this.cache === null) return null;
    // A direct check and a proxy check are different evidence and never share
    // a cache entry.
    if (this.cache.key !== (proxyAddr ?? 'direct')) return null;
    const age = this.now().getTime() - this.cache.at;
    if (age < 0 || age > ttl) return null;
    // A cached copy is never "fresh": the run that produced it may have been
    // forced, but this answer was not measured now.
    return {
      ...this.cache.report,
      fresh: false,
      cached: true,
      ageMs: age,
    };
  }

  invalidate(): void {
    this.cache = null;
  }

  async check(input: {
    readonly proxyAddr?: string;
    /** Only an explicit opt-in may compare a direct result. */
    readonly allowDirect?: boolean;
    readonly timeoutMs?: number;
    /**
     * Bypass a still-valid cache entry. A caller that claims “this run measured
     * the exit” must set it: serving a cached report as a new measurement is
     * exactly the false claim the startup check is not allowed to make. The
     * request itself keeps the same timeout, body limit and source fan-out.
     */
    readonly forceFresh?: boolean;
  } = {}): Promise<ExitIpReport> {
    const allowDirect = input.allowDirect === true;
    if (input.proxyAddr === undefined && !allowDirect) {
      throw new ExitIpError(
        'proxy_missing',
        'an exit-IP check needs an explicit proxy address (direct is opt-in)',
      );
    }
    const sources = this.deps.sources ?? DEFAULT_EXIT_IP_SOURCES;
    if (sources.length === 0) {
      throw new ExitIpError('invalid_source', 'no exit-IP sources are configured');
    }
    const key = input.proxyAddr ?? 'direct';
    const forceFresh = input.forceFresh === true;
    if (!forceFresh) {
      const cached = this.getCached(input.proxyAddr);
      if (cached !== null) return { ...cached, fresh: false };
    }

    const request = this.deps.request ?? requestRaw;
    const timeoutMs = input.timeoutMs ?? 5_000;
    const checkedAt = this.now().toISOString();
    const results = await Promise.all(
      sources.map(async (source): Promise<ExitIpSourceResult> => {
        const base = {
          sourceId: source.id,
          url: source.url,
          target: targetOf(source.url),
          checkedAt,
        } as const;
        try {
          const response = await request({
            url: source.url,
            method: 'GET',
            headers: { accept: 'application/json, text/plain' },
            timeoutMs,
            maxBytes: 64 * 1024,
            ...(input.proxyAddr === undefined
              ? {}
              : { proxy: input.proxyAddr }),
          });
          if (response.statusCode < 200 || response.statusCode >= 300) {
            return {
              ...base,
              status: 'request_failed',
              ip: null,
              family: null,
              error: `HTTP ${String(response.statusCode)}`,
              region: null,
              regionStatus: 'source_failed',
            };
          }
          const parsed = parseBody(response.body.toString('utf8'));
          if (parsed === null || parsed.ip === null) {
            return {
              ...base,
              status: 'invalid_body',
              ip: null,
              family: null,
              error: 'response did not contain a valid IP address',
              region: null,
              regionStatus:
                parsed === null || parsed.regionStatus === 'reported'
                  ? 'unassociated'
                  : parsed.regionStatus,
            };
          }
          return {
            ...base,
            status: 'ok',
            ip: parsed.ip,
            family: isIP(parsed.ip) as 4 | 6,
            error: null,
            region:
              parsed.region === null
                ? null
                : { ...parsed.region, sourceId: source.id },
            regionStatus: parsed.regionStatus,
          };
        } catch (error) {
          return {
            ...base,
            status: isTimeout(error) ? 'timeout' : 'request_failed',
            ip: null,
            family: null,
            error: messageOf(error),
            region: null,
            regionStatus: 'source_failed',
          };
        }
      }),
    );

    const ok = results.filter((entry) => entry.status === 'ok');
    const addresses = [...new Set(ok.map((entry) => entry.ip as string))];
    const consistent = ok.length >= 2 ? addresses.length === 1 : null;
    const ip =
      addresses.length === 1 && (consistent === true || ok.length === 1)
        ? addresses[0] as string
        : null;
    // A region belongs to the address it was reported for. When the sources
    // agree on one address, take the first region that came from a source
    // which reported that same address; otherwise there is no “the exit” to
    // locate, and each source keeps its own answer in `sources`.
    const withRegion =
      ip === null
        ? []
        : results.filter((entry) => entry.status === 'ok' && entry.ip === ip && entry.region !== null);
    const region = withRegion.length === 0 ? null : (withRegion[0] as ExitIpSourceResult).region;
    const regionStatus: ExitIpRegionStatus =
      ip !== null
        ? region === null
          ? 'not_reported'
          : 'reported'
        : ok.length === 0
          ? 'source_failed'
          : 'disagreeing';
    const report: ExitIpReport = {
      checkedAt,
      proxyAddr: input.proxyAddr ?? null,
      transport: input.proxyAddr === undefined ? 'direct' : 'proxy',
      provesProxyExit: input.proxyAddr !== undefined,
      consistent,
      ip,
      family: ip === null ? null : (isIP(ip) as 4 | 6),
      sources: results,
      region,
      regionStatus,
      fresh: forceFresh,
      cached: false,
      ageMs: 0,
    };
    this.cache = { key, at: Date.parse(report.checkedAt), report };
    return report;
  }
}
