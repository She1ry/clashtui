/**
 * Optional declarative mixin (`extensions/mixin.yaml`).
 *
 * Pure stage over the final candidate; supports exactly five keys. Unknown
 * keys or wrong types abort the apply before anything is written.
 */

import { readFileSync, statSync } from 'node:fs';
import { parseDocument } from 'yaml';
import { ExtensionError, resolveExtensionPath, type MixinSettings } from './settings.js';

export const SUPPORTED_KEYS = [
  'prepend-rules',
  'append-rules',
  'set',
  'fill-if-absent',
  'inject-node',
] as const;

type JsonMap = Record<string, unknown>;

function isMap(value: unknown): value is JsonMap {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function takeMapping(value: unknown, key: string): JsonMap {
  if (!isMap(value)) {
    throw new ExtensionError(`mixin key ${JSON.stringify(key)} must be a YAML mapping`);
  }
  return value;
}

function takeSequence(value: unknown, key: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new ExtensionError(`mixin key ${JSON.stringify(key)} must be a YAML list`);
  }
  return value;
}

function applyRules(
  out: JsonMap,
  mix: JsonMap,
  keyName: string,
  prepend: boolean,
): void {
  if (!Object.prototype.hasOwnProperty.call(mix, keyName)) return;
  const items = takeSequence(mix[keyName], keyName);
  delete mix[keyName];
  const existing = out['rules'];
  let rules: unknown[];
  if (existing === undefined) rules = [];
  else if (Array.isArray(existing)) rules = structuredClone(existing);
  else throw new ExtensionError("config key 'rules' is not a list");
  out['rules'] = prepend ? [...structuredClone(items), ...rules] : [...rules, ...structuredClone(items)];
}

function applySet(
  out: JsonMap,
  mix: JsonMap,
  keyName: string,
  onlyIfAbsent: boolean,
): void {
  if (!Object.prototype.hasOwnProperty.call(mix, keyName)) return;
  const entries = takeMapping(mix[keyName], keyName);
  delete mix[keyName];
  for (const [key, value] of Object.entries(entries)) {
    if (onlyIfAbsent && Object.prototype.hasOwnProperty.call(out, key)) {
      continue;
    }
    out[key] = structuredClone(value);
  }
}

function applyInjectNode(out: JsonMap, mix: JsonMap): void {
  if (!Object.prototype.hasOwnProperty.call(mix, 'inject-node')) return;
  const injections = takeMapping(mix['inject-node'], 'inject-node');
  delete mix['inject-node'];

  const existing = out['proxy-groups'];
  let groups: unknown[];
  if (existing === undefined) groups = [];
  else if (Array.isArray(existing)) groups = structuredClone(existing);
  else throw new ExtensionError("config key 'proxy-groups' is not a list");

  for (const [name, nodesValue] of Object.entries(injections)) {
    const nodes = takeSequence(nodesValue, 'inject-node values');
    let found = false;
    for (const group of groups) {
      if (!isMap(group) || group['name'] !== name) continue;
      const proxiesValue = group['proxies'];
      let proxies: unknown[];
      if (proxiesValue === undefined) proxies = [];
      else if (Array.isArray(proxiesValue)) proxies = structuredClone(proxiesValue);
      else {
        throw new ExtensionError(
          `proxy-group ${JSON.stringify(name)} 'proxies' is not a list`,
        );
      }
      const added: unknown[] = [];
      for (const node of structuredClone(nodes)) {
        if (!proxies.includes(node) && !added.includes(node)) added.push(node);
      }
      added.push(...proxies);
      group['proxies'] = added;
      found = true;
      break;
    }
    if (!found) {
      throw new ExtensionError(
        `inject-node: proxy-group ${JSON.stringify(name)} not found in config`,
      );
    }
  }
  out['proxy-groups'] = groups;
}

/** Apply a mixin file; a missing file is a no-op. */
export function applyMixin(
  candidate: Record<string, unknown>,
  settings: MixinSettings,
  configRoot: string,
): Record<string, unknown> {
  const path = resolveExtensionPath(settings.file, configRoot);
  let isFile = false;
  try {
    isFile = statSync(path).isFile();
  } catch {
    isFile = false;
  }
  if (!isFile) return structuredClone(candidate);

  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new ExtensionError(
      `Failed to read mixin file ${path}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  const document = parseDocument(text);
  if (document.errors.length > 0) {
    throw new ExtensionError(
      `Failed to parse mixin file ${path}: ${document.errors[0]?.message ?? 'invalid YAML'}`,
    );
  }
  const value = document.toJS({ mapAsMap: false });
  if (!isMap(value)) {
    throw new ExtensionError('mixin key "<top level>" must be a YAML mapping');
  }
  const mix = structuredClone(value);

  for (const key of Object.keys(mix)) {
    if (!(SUPPORTED_KEYS as readonly string[]).includes(key)) {
      throw new ExtensionError(
        `unknown mixin key ${JSON.stringify(key)} in ${path} (supported: ${SUPPORTED_KEYS.join(', ')})`,
      );
    }
  }

  const out = structuredClone(candidate);
  applyRules(out, mix, 'prepend-rules', true);
  applyRules(out, mix, 'append-rules', false);
  applySet(out, mix, 'set', false);
  applySet(out, mix, 'fill-if-absent', true);
  applyInjectNode(out, mix);
  return out;
}
