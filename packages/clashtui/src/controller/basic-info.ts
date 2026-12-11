/**
 * Controller/proxy discovery from the core override (`config/core.rs`).
 */

import { HttpError } from './http.js';

export interface MihomoBasicInfo {
  readonly externalController: string;
  readonly mixedPort?: number;
  readonly port?: number;
  readonly socksPort?: number;
  readonly secret?: string;
  readonly globalUa?: string;
}

function isMap(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function portValue(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined;
  if (value < 1 || value > 65535) return undefined;
  return value;
}

/** Normalize `external-controller` into a base URL (port of `normalize_controller`). */
export function normalizeController(raw: string): string {
  const value = raw.trim();
  if (value === '') {
    throw new HttpError('external-controller is empty');
  }
  if (/[\s\u0000-\u001f\u007f]/.test(value)) {
    throw new HttpError(
      'external-controller contains whitespace or control characters',
    );
  }
  let scheme: 'http' | 'https';
  let rest: string;
  if (value.startsWith('https://')) {
    scheme = 'https';
    rest = value.slice('https://'.length);
  } else if (value.startsWith('http://')) {
    scheme = 'http';
    rest = value.slice('http://'.length);
  } else {
    scheme = 'http';
    rest = value;
  }
  if (rest === '') throw new HttpError('external-controller has no host');
  if (rest.includes('/') || rest.includes('?') || rest.includes('#')) {
    throw new HttpError(
      'external-controller must be host:port without a path',
    );
  }
  if (rest.startsWith('0.0.0.0')) {
    rest = `127.0.0.1${rest.slice('0.0.0.0'.length)}`;
  }
  return `${scheme}://${rest}`;
}

/** Parse the Mihomo override mapping. */
export function parseMihomoBasicInfo(override: unknown): MihomoBasicInfo {
  if (!isMap(override)) {
    throw new HttpError('core_override_config.yaml must be a mapping');
  }
  const controller = override['external-controller'];
  if (typeof controller !== 'string') {
    throw new HttpError('external-controller is missing');
  }
  const info: {
    externalController: string;
    mixedPort?: number;
    port?: number;
    socksPort?: number;
    secret?: string;
    globalUa?: string;
  } = { externalController: normalizeController(controller) };
  const mixedPort = portValue(override['mixed-port']);
  if (mixedPort !== undefined) info.mixedPort = mixedPort;
  const port = portValue(override['port']);
  if (port !== undefined) info.port = port;
  const socksPort = portValue(override['socks-port']);
  if (socksPort !== undefined) info.socksPort = socksPort;
  const secret = stringValue(override['secret']);
  if (secret !== undefined) info.secret = secret;
  const globalUa = stringValue(override['global-ua']);
  if (globalUa !== undefined) info.globalUa = globalUa;
  return info;
}

/** Proxy address for `with_proxy` downloads, matching `BasicInfo::get_proxy_addr`. */
export function proxyAddress(info: MihomoBasicInfo): string | undefined {
  const httpPort = info.mixedPort ?? info.port;
  if (httpPort !== undefined) return `http://127.0.0.1:${httpPort}`;
  if (info.socksPort !== undefined) {
    return `socks5://127.0.0.1:${info.socksPort}`;
  }
  return undefined;
}
