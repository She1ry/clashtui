/**
 * Stable identifiers and revisions for the v2 data model.
 *
 * Instance, profile and generation IDs are random and never derived from a
 * display name, an IP address, a subscription URL or a credential: renaming a
 * profile, changing its source URL or switching airports must not change the
 * identity that schedules, history and lock files refer to.
 */

import { randomBytes } from 'node:crypto';

/** Identifier families that appear as path components and in records. */
export type IdKind = 'instance' | 'profile' | 'generation';

const ID_PREFIX: Readonly<Record<IdKind, string>> = {
  instance: 'inst',
  profile: 'prof',
  generation: 'gen',
};

/** 24 hex characters = 96 bits of randomness per ID. */
const ID_HEX_LENGTH = 24;
const ID_PATTERNS: Readonly<Record<IdKind, RegExp>> = {
  instance: /^inst_[0-9a-f]{24}$/,
  profile: /^prof_[0-9a-f]{24}$/,
  generation: /^gen_[0-9a-f]{24}$/,
};

/** Injection seam for tests; production uses `crypto.randomBytes`. */
export type RandomBytes = (size: number) => Buffer;

export const OPERATION_ID_PATTERN = /^op_([0-9a-f]{16})_([0-9a-f]{24})$/;

/** SHA-256 content digest used for managed assets and source fingerprints. */
export const CONTENT_DIGEST_PATTERN = /^[0-9a-f]{64}$/;

/** Generate a random stable ID of `kind`. */
export function makeId(kind: IdKind, random: RandomBytes = randomBytes): string {
  return `${ID_PREFIX[kind]}_${random(ID_HEX_LENGTH / 2).toString('hex')}`;
}

export function isId(kind: IdKind, value: string): boolean {
  return ID_PATTERNS[kind].test(value);
}

/** Throwing form of `isId`, used by parsers and path builders. */
export function assertId(kind: IdKind, value: unknown, where: string): string {
  if (typeof value !== 'string' || !ID_PATTERNS[kind].test(value)) {
    throw new Error(
      `${where}: expected a ${kind} ID (${ID_PREFIX[kind]}_<24 hex>), got ${JSON.stringify(value)}`,
    );
  }
  return value;
}

export function newInstanceId(random?: RandomBytes): string {
  return makeId('instance', random);
}

export function newProfileId(random?: RandomBytes): string {
  return makeId('profile', random);
}

export function newGenerationId(random?: RandomBytes): string {
  return makeId('generation', random);
}

export function isInstanceId(value: string): boolean {
  return isId('instance', value);
}

export function isProfileId(value: string): boolean {
  return isId('profile', value);
}

export function isGenerationId(value: string): boolean {
  return isId('generation', value);
}

export function isContentDigest(value: string): boolean {
  return CONTENT_DIGEST_PATTERN.test(value);
}

/** A fresh 16-hex operation epoch. Rotated on daemon restart and pruning. */
export function newOperationEpoch(random: RandomBytes = randomBytes): string {
  return random(8).toString('hex');
}

/** Build an operation ID that embeds its epoch and a random nonce. */
export function newOperationId(
  epoch: string,
  random: RandomBytes = randomBytes,
): string {
  assertOperationEpoch(epoch, 'operation epoch');
  return `op_${epoch}_${random(ID_HEX_LENGTH / 2).toString('hex')}`;
}

export function assertOperationEpoch(value: string, where: string): void {
  if (!/^[0-9a-f]{16}$/.test(value)) {
    throw new Error(`${where}: expected 16 lowercase hex characters`);
  }
}

export interface ParsedOperationId {
  readonly epoch: string;
  readonly nonce: string;
}

export function parseOperationId(value: string): ParsedOperationId | undefined {
  const match = OPERATION_ID_PATTERN.exec(value);
  if (match === null) return undefined;
  return { epoch: match[1] as string, nonce: match[2] as string };
}

export function isOperationId(value: string): boolean {
  return OPERATION_ID_PATTERN.test(value);
}

/** Revision counter carried by `state/current.json`. */
export type Revision = number;

export function assertRevision(value: unknown, where: string): Revision {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${where}: expected a non-negative safe integer revision`);
  }
  return value;
}

export function nextRevision(revision: Revision): Revision {
  assertRevision(revision, 'revision');
  return revision + 1;
}
