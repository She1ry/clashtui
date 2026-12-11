/**
 * Strict JSON shape validation shared by the v2 data model and the IPC layer.
 *
 * The v2 files are machine-authored: a wrong type, a missing field or an
 * unknown key means corruption or a version this build cannot understand. The
 * readers therefore validate eagerly and fail closed instead of coercing
 * values, and no reader creates or repairs a file.
 */

/** Shape/validation failure with a `where` path in the message. */
export class JsonShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JsonShapeError';
  }
}

/** A plain string-keyed object, in insertion order. */
export type JsonMap = Record<string, unknown>;

/** Narrow an unknown value to a `JsonMap` (arrays and null are excluded). */
export function isMap(value: unknown): value is JsonMap {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A value that can be serialized by `JSON.stringify` without coercion. */
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

function describe(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/**
 * Validate an object and (optionally) reject unknown keys.
 *
 * `keys` is the complete allowed key set; omit it only for free-form mappings
 * such as sparse personal settings.
 */
export function expectObject(
  value: unknown,
  where: string,
  keys?: readonly string[],
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new JsonShapeError(`${where}: expected an object, got ${describe(value)}`);
  }
  const record = value as Record<string, unknown>;
  if (keys !== undefined) {
    const allowed = new Set(keys);
    const unknown = Object.keys(record).filter((key) => !allowed.has(key));
    if (unknown.length > 0) {
      throw new JsonShapeError(
        `${where}: unknown key(s) ${unknown.map((key) => JSON.stringify(key)).join(', ')}`,
      );
    }
  }
  return record;
}

/** Require an own property to be present (a `null` value is allowed). */
export function expectPresent(
  record: Record<string, unknown>,
  key: string,
  where: string,
): unknown {
  if (!Object.prototype.hasOwnProperty.call(record, key)) {
    throw new JsonShapeError(`${where}.${key}: missing required field`);
  }
  return record[key];
}

export function expectArray(value: unknown, where: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw new JsonShapeError(`${where}: expected an array, got ${describe(value)}`);
  }
  return value;
}

export interface StringOptions {
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly pattern?: RegExp;
  readonly patternHint?: string;
}

export function expectString(
  value: unknown,
  where: string,
  options: StringOptions = {},
): string {
  if (typeof value !== 'string') {
    throw new JsonShapeError(`${where}: expected a string, got ${describe(value)}`);
  }
  if (options.minLength !== undefined && value.length < options.minLength) {
    throw new JsonShapeError(
      `${where}: must be at least ${String(options.minLength)} characters`,
    );
  }
  if (options.maxLength !== undefined && value.length > options.maxLength) {
    throw new JsonShapeError(
      `${where}: must be at most ${String(options.maxLength)} characters`,
    );
  }
  if (options.pattern !== undefined && !options.pattern.test(value)) {
    throw new JsonShapeError(
      `${where}: expected ${options.patternHint ?? options.pattern.source}`,
    );
  }
  return value;
}

export function expectNullableString(
  value: unknown,
  where: string,
  options: StringOptions = {},
): string | null {
  if (value === null) return null;
  return expectString(value, where, options);
}

export function expectBoolean(value: unknown, where: string): boolean {
  if (typeof value !== 'boolean') {
    throw new JsonShapeError(`${where}: expected a boolean, got ${describe(value)}`);
  }
  return value;
}

export interface IntegerOptions {
  readonly min?: number;
  readonly max?: number;
}

export function expectInteger(
  value: unknown,
  where: string,
  options: IntegerOptions = {},
): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new JsonShapeError(
      `${where}: expected a safe integer, got ${describe(value)}`,
    );
  }
  if (options.min !== undefined && value < options.min) {
    throw new JsonShapeError(`${where}: must be >= ${String(options.min)}`);
  }
  if (options.max !== undefined && value > options.max) {
    throw new JsonShapeError(`${where}: must be <= ${String(options.max)}`);
  }
  return value;
}

export function expectNullableInteger(
  value: unknown,
  where: string,
  options: IntegerOptions = {},
): number | null {
  if (value === null) return null;
  return expectInteger(value, where, options);
}

export function expectLiteral<T extends string>(
  value: unknown,
  where: string,
  values: readonly T[],
): T {
  if (typeof value !== 'string' || !(values as readonly string[]).includes(value)) {
    throw new JsonShapeError(
      `${where}: expected one of ${values.join(' | ')}, got ${JSON.stringify(value)}`,
    );
  }
  return value as T;
}

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Require a canonical UTC ISO-8601 timestamp (`toISOString()` form). */
export function expectTimestamp(value: unknown, where: string): string {
  const text = expectString(value, where);
  if (!ISO_TIMESTAMP.test(text) || Number.isNaN(Date.parse(text))) {
    throw new JsonShapeError(
      `${where}: expected an ISO-8601 UTC timestamp (YYYY-MM-DDTHH:MM:SS.sssZ)`,
    );
  }
  return text;
}

export function expectNullableTimestamp(
  value: unknown,
  where: string,
): string | null {
  if (value === null) return null;
  return expectTimestamp(value, where);
}

export function expectStringArray(
  value: unknown,
  where: string,
  options: { readonly maxItems?: number } = {},
): readonly string[] {
  const entries = expectArray(value, where);
  if (options.maxItems !== undefined && entries.length > options.maxItems) {
    throw new JsonShapeError(
      `${where}: at most ${String(options.maxItems)} entries are allowed`,
    );
  }
  return entries.map((entry, index) =>
    expectString(entry, `${where}[${String(index)}]`),
  );
}

/** Parse text as one JSON object (no trailing content, no BOM coercion). */
export function parseJsonObject(text: string, where: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new JsonShapeError(
      `${where}: invalid JSON (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  return expectObject(value, where);
}

export interface JsonLimits {
  /** Maximum nesting depth; defaults to 16. */
  readonly maxDepth?: number;
  /** Maximum serialized size in bytes; omitted means unbounded. */
  readonly maxBytes?: number;
}

/**
 * Validate a JSON-compatible value: no `undefined`, functions, bigints,
 * symbols, non-finite numbers, class instances or cycles.
 */
export function expectJsonValue(
  value: unknown,
  where: string,
  limits: JsonLimits = {},
): JsonValue {
  const maxDepth = limits.maxDepth ?? 16;
  const seen = new Set<object>();

  const visit = (node: unknown, path: string, depth: number): JsonValue => {
    if (depth > maxDepth) {
      throw new JsonShapeError(`${path}: nesting exceeds ${String(maxDepth)} levels`);
    }
    if (node === null || typeof node === 'boolean' || typeof node === 'string') {
      return node;
    }
    if (typeof node === 'number') {
      if (!Number.isFinite(node)) {
        throw new JsonShapeError(`${path}: non-finite numbers are not JSON`);
      }
      return node;
    }
    if (typeof node !== 'object') {
      throw new JsonShapeError(`${path}: ${typeof node} is not a JSON value`);
    }
    if (seen.has(node)) {
      throw new JsonShapeError(`${path}: cyclic value`);
    }
    seen.add(node);
    try {
      if (Array.isArray(node)) {
        return node.map((entry, index) => visit(entry, `${path}[${String(index)}]`, depth + 1));
      }
      const prototype = Object.getPrototypeOf(node);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new JsonShapeError(`${path}: only plain objects are JSON values`);
      }
      const result: Record<string, JsonValue> = {};
      for (const [key, entry] of Object.entries(node as Record<string, unknown>)) {
        result[key] = visit(entry, `${path}.${key}`, depth + 1);
      }
      return result;
    } finally {
      seen.delete(node);
    }
  };

  const result = visit(value, where, 0);
  if (limits.maxBytes !== undefined) {
    const bytes = Buffer.byteLength(JSON.stringify(result), 'utf8');
    if (bytes > limits.maxBytes) {
      throw new JsonShapeError(
        `${where}: serialized JSON is ${String(bytes)} bytes, limit is ${String(limits.maxBytes)}`,
      );
    }
  }
  return result;
}

/** Sorted-key JSON used for digests. Input must already be a `JsonValue`. */
export function canonicalJson(value: JsonValue): string {
  const normalize = (node: JsonValue): JsonValue => {
    if (Array.isArray(node)) return node.map(normalize);
    if (node !== null && typeof node === 'object') {
      const record = node as { readonly [key: string]: JsonValue };
      const result: Record<string, JsonValue> = {};
      for (const key of Object.keys(record).sort()) {
        result[key] = normalize(record[key] as JsonValue);
      }
      return result;
    }
    return node;
  };
  return JSON.stringify(normalize(value));
}
