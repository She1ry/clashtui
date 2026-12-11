/**
 * Strict YAML -> JSON conversion for the v1 script protocol.
 *
 * The Rust hook rejects values JSON cannot represent losslessly: non-string
 * mapping keys, YAML tags and non-finite numbers. The same checks are applied
 * here; with the hook disabled this module is not used.
 */

import { isMap, isScalar, isSeq, parseDocument } from 'yaml';
import { ExtensionError } from './settings.js';

function taggedError(tag: string): ExtensionError {
  return new ExtensionError(
    `script override cannot represent a YAML tagged value (${tag}). ` +
      'Convert it to a plain value or disable the hook.',
  );
}

function nodeToJson(node: unknown, path: string): unknown {
  if (isScalar(node)) {
    if (node.tag !== undefined && !node.tag.startsWith('!!')) {
      throw taggedError(node.tag);
    }
    const value = node.value;
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new ExtensionError(`YAML number ${value} is not finite`);
    }
    if (
      value !== null &&
      typeof value !== 'string' &&
      typeof value !== 'number' &&
      typeof value !== 'boolean'
    ) {
      throw new ExtensionError(
        `script override cannot represent the YAML scalar at ${path}`,
      );
    }
    return value;
  }

  if (isSeq(node)) {
    return node.items.map((item, index) => nodeToJson(item, `${path}[${index}]`));
  }

  if (isMap(node)) {
    if (node.tag !== undefined) throw taggedError(node.tag);
    const result: Record<string, unknown> = {};
    for (const pair of node.items) {
      const key = pair.key;
      if (!isScalar(key) || typeof key.value !== 'string') {
        throw new ExtensionError(
          'script override cannot represent a non-string YAML mapping key. ' +
            'Convert it to a string key or disable the hook.',
        );
      }
      result[key.value] = nodeToJson(
        pair.value,
        `${path}.${key.value}`,
      );
    }
    return result;
  }

  throw new ExtensionError(`unsupported YAML node at ${path}`);
}

/** Convert YAML text to strict JSON-compatible data or throw. */
export function yamlToJsonStrict(text: string): unknown {
  const document = parseDocument(text);
  if (document.errors.length > 0) {
    throw new ExtensionError(
      document.errors[0]?.message ?? 'invalid YAML',
    );
  }
  return nodeToJson(document.contents, '$');
}

/** Validate that a value can be represented by JSON without loss. */
export function assertJsonCompatible(value: unknown, path = '$'): void {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean'
  ) {
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new ExtensionError(`YAML number ${value} is not finite`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      assertJsonCompatible(item, `${path}[${index}]`),
    );
    return;
  }
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new ExtensionError(
        `script override cannot represent the value at ${path}`,
      );
    }
    for (const [key, item] of Object.entries(value)) {
      assertJsonCompatible(item, `${path}.${key}`);
    }
    return;
  }
  throw new ExtensionError(
    `script override cannot represent the value at ${path} (${typeof value})`,
  );
}

/** Validate and clone a script-supplied JSON object as a plain mapping. */
export function jsonToYamlMapping(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ExtensionError("'config' must be a JSON object/mapping");
  }
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    result[key] = jsonToYamlValue(item);
  }
  return result;
}

function jsonToYamlValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(jsonToYamlValue);
  if (typeof value === 'object' && value !== null) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = jsonToYamlValue(item);
    }
    return result;
  }
  return value;
}
