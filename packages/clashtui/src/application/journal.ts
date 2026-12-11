/**
 * Publish journal and apply-state transitions (design §6).
 *
 * The journal is written and fsynced before the runtime pointer moves. It
 * records the previous revision, the previous pointer target, the target
 * generation and a private copy of the previous authoritative state, so a
 * daemon restart can reconcile an interrupted publish without downloading,
 * running a script or guessing a success.
 */

import { readFileSync, readdirSync, unlinkSync } from 'node:fs';

import { writeAtomicDetailed } from '../config/atomic.js';
import { assertId, isOperationId, type Revision } from '../config/ids.js';
import {
  PRIVATE_FILE_MODE,
  ensurePrivateDir,
  instancePaths,
  resolveWithin,
} from '../config/instance.js';
import {
  JsonShapeError,
  expectBoolean,
  expectInteger,
  expectLiteral,
  expectObject,
  expectString,
  expectTimestamp,
  isMap,
  type JsonMap,
} from '../config/json.js';
import {
  STATE_SCHEMA_VERSION,
  StateV2Error,
  parseStateV2,
  type ApplyState,
  type StateV2,
} from '../config/state-v2.js';
import { fingerprintFromMapping, type Fingerprint } from '../extensions/deploy.js';

export const PUBLISH_JOURNAL_SCHEMA_VERSION = 1;
export const PUBLISH_STATE_BACKUP_SUFFIX = '.state.bak';

/** Publication classification (design §6); new names extend the deploy set. */
export const PUBLISH_OUTCOMES = [
  'applied_confirmed',
  'applied_unconfirmed',
  'saved_pending_start',
  'pending_restart',
  'failed_unchanged',
  'failed_disk_restored_runtime_unknown',
  'failed_recovery_required',
] as const;

export type PublishOutcomeKind = (typeof PUBLISH_OUTCOMES)[number];

export function isCommittedOutcome(outcome: PublishOutcomeKind): boolean {
  return (
    outcome === 'applied_confirmed' ||
    outcome === 'applied_unconfirmed' ||
    outcome === 'saved_pending_start' ||
    outcome === 'pending_restart'
  );
}

export function isAppliedOutcome(outcome: PublishOutcomeKind): boolean {
  return outcome === 'applied_confirmed' || outcome === 'applied_unconfirmed';
}

/** Journal phase; advisory only — authoritative state wins during recovery. */
export type PublishPhase = 'prepared' | 'publishing' | 'committed';

export const PUBLISH_PHASES: readonly PublishPhase[] = [
  'prepared',
  'publishing',
  'committed',
];

export type PlannedServiceAction = 'none' | 'reload' | 'restart';

export const PLANNED_SERVICE_ACTIONS: readonly PlannedServiceAction[] = [
  'none',
  'reload',
  'restart',
];

/** `transactions/<operation-id>.json`. */
export interface PublishJournal {
  readonly schemaVersion: 1;
  readonly operationId: string;
  readonly profileId: string;
  readonly generationId: string;
  readonly previousGenerationId: string | null;
  /** Raw `readlink` result of `runtime/current` before the publish. */
  readonly previousPointer: string | null;
  readonly previousRevision: Revision;
  readonly previousStatePresent: boolean;
  readonly targetRevision: Revision;
  /** File name (not path) of the private previous-state copy. */
  readonly previousStateBackup: string;
  readonly phase: PublishPhase;
  readonly plannedServiceAction: PlannedServiceAction;
  readonly createdAt: string;
}

export class JournalError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'JournalError';
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function transactionsDir(instanceRoot: string): string {
  return instancePaths(instanceRoot).transactionsDir;
}

export function journalPath(instanceRoot: string, operationId: string): string {
  if (!isOperationId(operationId)) {
    throw new JournalError(
      `invalid operation ID ${JSON.stringify(operationId)} for a journal`,
    );
  }
  return resolveWithin(transactionsDir(instanceRoot), `${operationId}.json`);
}

export function stateBackupPath(
  instanceRoot: string,
  operationId: string,
): string {
  if (!isOperationId(operationId)) {
    throw new JournalError(
      `invalid operation ID ${JSON.stringify(operationId)} for a state backup`,
    );
  }
  return resolveWithin(
    transactionsDir(instanceRoot),
    `${operationId}${PUBLISH_STATE_BACKUP_SUFFIX}`,
  );
}

function parseOptionalString(value: unknown, where: string): string | null {
  if (value === null) return null;
  return expectString(value, where, { minLength: 1, maxLength: 4096 });
}

export function parsePublishJournal(
  value: unknown,
  where = 'publish journal',
): PublishJournal {
  const record = expectObject(value, where, [
    'schemaVersion',
    'operationId',
    'profileId',
    'generationId',
    'previousGenerationId',
    'previousPointer',
    'previousRevision',
    'previousStatePresent',
    'targetRevision',
    'previousStateBackup',
    'phase',
    'plannedServiceAction',
    'createdAt',
  ]);
  const schemaVersion = expectInteger(record['schemaVersion'], `${where}.schemaVersion`);
  if (schemaVersion !== PUBLISH_JOURNAL_SCHEMA_VERSION) {
    throw new JsonShapeError(
      `${where}: unsupported journal schema version ${String(schemaVersion)}`,
    );
  }
  const operationId = expectString(record['operationId'], `${where}.operationId`);
  if (!isOperationId(operationId)) {
    throw new JsonShapeError(`${where}.operationId: expected an operation ID`);
  }
  const previousRevision = expectInteger(
    record['previousRevision'],
    `${where}.previousRevision`,
    { min: 0 },
  );
  const targetRevision = expectInteger(
    record['targetRevision'],
    `${where}.targetRevision`,
    { min: 1 },
  );
  if (targetRevision !== previousRevision + 1) {
    throw new JsonShapeError(
      `${where}.targetRevision: expected previousRevision + 1`,
    );
  }
  const previousGenerationId =
    record['previousGenerationId'] === null
      ? null
      : expectString(record['previousGenerationId'], `${where}.previousGenerationId`);
  if (previousGenerationId !== null) {
    assertId('generation', previousGenerationId, `${where}.previousGenerationId`);
  }
  const previousStateBackup = expectString(
    record['previousStateBackup'],
    `${where}.previousStateBackup`,
    { minLength: 1, maxLength: 256 },
  );
  if (
    previousStateBackup.includes('/') ||
    previousStateBackup.includes('\\') ||
    previousStateBackup === '.' ||
    previousStateBackup === '..'
  ) {
    throw new JsonShapeError(
      `${where}.previousStateBackup: expected a file name in transactions/`,
    );
  }
  return {
    schemaVersion: PUBLISH_JOURNAL_SCHEMA_VERSION,
    operationId,
    profileId: expectString(record['profileId'], `${where}.profileId`),
    generationId: expectString(record['generationId'], `${where}.generationId`),
    previousGenerationId,
    previousPointer: parseOptionalString(
      record['previousPointer'],
      `${where}.previousPointer`,
    ),
    previousRevision,
    previousStatePresent: expectBoolean(
      record['previousStatePresent'],
      `${where}.previousStatePresent`,
    ),
    targetRevision,
    previousStateBackup,
    phase: expectLiteral(record['phase'], `${where}.phase`, PUBLISH_PHASES),
    plannedServiceAction: expectLiteral(
      record['plannedServiceAction'],
      `${where}.plannedServiceAction`,
      PLANNED_SERVICE_ACTIONS,
    ),
    createdAt: expectTimestamp(record['createdAt'], `${where}.createdAt`),
  };
}

export function serializePublishJournal(journal: PublishJournal): string {
  return `${JSON.stringify(parsePublishJournal(journal), null, 2)}\n`;
}

/** Write/replace the journal and its private state backup. */
export function writePublishJournal(
  instanceRoot: string,
  journal: PublishJournal,
  previousStateBytes: Uint8Array | null,
  io?: import('../config/atomic.js').AtomicIo,
): string | null {
  const directory = transactionsDir(instanceRoot);
  ensurePrivateDir(directory);
  if (journal.previousStatePresent) {
    if (previousStateBytes === null) {
      throw new JournalError(
        'previous state exists but no backup bytes were supplied',
      );
    }
    writeAtomicDetailed(
      stateBackupPath(instanceRoot, journal.operationId),
      previousStateBytes,
      {
        defaultMode: PRIVATE_FILE_MODE,
        ...(io === undefined ? {} : { io }),
      },
    );
  }
  const outcome = writeAtomicDetailed(
    journalPath(instanceRoot, journal.operationId),
    serializePublishJournal(journal),
    { defaultMode: PRIVATE_FILE_MODE, ...(io === undefined ? {} : { io }) },
  );
  return outcome.durabilityWarning;
}

/** Update only the journal JSON (its state backup stays in place). */
export function publishJournalPhase(
  instanceRoot: string,
  journal: PublishJournal,
  io?: import('../config/atomic.js').AtomicIo,
): string | null {
  const outcome = writeAtomicDetailed(
    journalPath(instanceRoot, journal.operationId),
    serializePublishJournal(journal),
    { defaultMode: PRIVATE_FILE_MODE, ...(io === undefined ? {} : { io }) },
  );
  return outcome.durabilityWarning;
}

export function readPublishJournal(
  instanceRoot: string,
  operationId: string,
): PublishJournal | undefined {
  const path = journalPath(instanceRoot, operationId);
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new JournalError(`Failed to read journal ${path}: ${messageOf(error)}`, {
      cause: error,
    });
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new JournalError(`Corrupt journal ${path}: ${messageOf(error)}`, {
      cause: error,
    });
  }
  try {
    return parsePublishJournal(value, path);
  } catch (error) {
    throw new JournalError(`Corrupt journal ${path}: ${messageOf(error)}`, {
      cause: error,
    });
  }
}

export function listPublishJournals(instanceRoot: string): PublishJournal[] {
  const directory = transactionsDir(instanceRoot);
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new JournalError(
      `Failed to list journals in ${directory}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  const journals: PublishJournal[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const operationId = name.slice(0, -'.json'.length);
    if (!isOperationId(operationId)) continue;
    const journal = readPublishJournal(instanceRoot, operationId);
    if (journal !== undefined) journals.push(journal);
  }
  journals.sort((a, b) =>
    a.createdAt === b.createdAt
      ? a.operationId.localeCompare(b.operationId)
      : a.createdAt.localeCompare(b.createdAt),
  );
  return journals;
}

export function readStateBackup(
  instanceRoot: string,
  journal: PublishJournal,
): StateV2 | undefined {
  const path = resolveWithin(
    transactionsDir(instanceRoot),
    journal.previousStateBackup,
  );
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new JournalError(
      `Failed to read previous-state backup ${path}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  try {
    return parseStateV2(JSON.parse(text), path);
  } catch (error) {
    throw new JournalError(
      `Corrupt previous-state backup ${path}: ${messageOf(error)}`,
      { cause: error },
    );
  }
}

/** Remove the journal and its backup (after a reconciled/finished publish). */
export function clearPublishJournal(
  instanceRoot: string,
  operationId: string,
): void {
  for (const path of [
    journalPath(instanceRoot, operationId),
    stateBackupPath(instanceRoot, operationId),
  ]) {
    try {
      unlinkSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new JournalError(`Failed to remove ${path}: ${messageOf(error)}`, {
          cause: error,
        });
      }
    }
  }
}

export function applyStateForOutcome(
  outcome: PublishOutcomeKind,
  generationId: string,
  now: string,
  matchedFields: readonly string[],
): ApplyState {
  switch (outcome) {
    case 'applied_confirmed':
      return { kind: 'applied', generationId, appliedAt: now };
    case 'applied_unconfirmed':
      return {
        kind: 'unconfirmed',
        generationId,
        appliedAt: now,
        matchedFields,
      };
    case 'saved_pending_start':
      return { kind: 'saved_pending_start', generationId, savedAt: now };
    case 'pending_restart':
      return { kind: 'pending_restart', generationId, savedAt: now };
    default:
      throw new StateV2Error(
        `failure outcome ${outcome} is not a persisted apply state`,
      );
  }
}

export interface StateAfterPublishInput {
  readonly state: StateV2;
  readonly profileId: string;
  readonly generationId: string;
  readonly operationId: string;
  readonly outcome: PublishOutcomeKind;
  readonly now: string;
  readonly matchedFields: readonly string[];
}

/**
 * Authoritative state after a committed publish.
 *
 * `pending_restart` changes the saved generation but deliberately keeps the
 * active profile/generation: the pointer was not switched, so the next core
 * start must not silently pick up an unconfirmed candidate.
 */
export function stateAfterPublish(input: StateAfterPublishInput): StateV2 {
  if (!isCommittedOutcome(input.outcome)) {
    throw new StateV2Error(
      `stateAfterPublish requires a committed outcome, got ${input.outcome}`,
    );
  }
  const profile = input.state.profiles[input.profileId];
  if (profile === undefined) {
    throw new StateV2Error(
      `profile ${input.profileId} is not present in the state being committed`,
    );
  }
  const revision = input.state.revision + 1;
  const apply = applyStateForOutcome(
    input.outcome,
    input.generationId,
    input.now,
    input.matchedFields,
  );
  const active =
    input.outcome === 'pending_restart'
      ? {
          activeProfileId: input.state.activeProfileId,
          activeGenerationId: input.state.activeGenerationId,
        }
      : {
          activeProfileId: input.profileId,
          activeGenerationId: input.generationId,
        };
  const applied = isAppliedOutcome(input.outcome);
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    revision,
    activeProfileId: active.activeProfileId,
    activeGenerationId: active.activeGenerationId,
    lastCommittedOperationId: input.operationId,
    updatedAt: input.now,
    profiles: {
      ...input.state.profiles,
      [input.profileId]: {
        ...profile,
        saved: { generationId: input.generationId, revision },
        apply,
        metadata: {
          ...profile.metadata,
          lastApplyAt: applied ? input.now : profile.metadata.lastApplyAt,
        },
      },
    },
  };
}

export interface SaveGenerationStateInput {
  readonly state: StateV2;
  readonly profileId: string;
  readonly generationId: string;
  readonly operationId: string;
  readonly now: string;
}

/**
 * State after a generation was saved but deliberately not applied.
 *
 * The active profile/generation and the runtime pointer stay untouched: a
 * saved generation is a durable candidate, not live configuration.
 */
export function stateWithSavedGeneration(
  input: SaveGenerationStateInput,
): StateV2 {
  const profile = input.state.profiles[input.profileId];
  if (profile === undefined) {
    throw new StateV2Error(
      `profile ${input.profileId} is not present in the state being saved`,
    );
  }
  const revision = input.state.revision + 1;
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    revision,
    activeProfileId: input.state.activeProfileId,
    activeGenerationId: input.state.activeGenerationId,
    lastCommittedOperationId: input.operationId,
    updatedAt: input.now,
    profiles: {
      ...input.state.profiles,
      [input.profileId]: {
        ...profile,
        saved: { generationId: input.generationId, revision },
        apply: { kind: 'saved' },
      },
    },
  };
}

export interface RecoveryRequiredStateInput {
  readonly state: StateV2;
  readonly profileId: string;
  /** Generation involved in the interrupted publish, when known. */
  readonly generationId: string | null;
  readonly reason: string;
  readonly now: string;
}

/**
 * State after recovery could not prove a safe outcome.
 *
 * The active configuration is left as it is (the proxy keeps running) and the
 * profile is marked `recovery_required`, which the mutation gate treats as a
 * stop for further business writes.
 */
export function stateWithRecoveryRequired(
  input: RecoveryRequiredStateInput,
): StateV2 {
  const profile = input.state.profiles[input.profileId];
  if (profile === undefined) {
    throw new StateV2Error(
      `profile ${input.profileId} is not present in the state being marked`,
    );
  }
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    revision: input.state.revision + 1,
    activeProfileId: input.state.activeProfileId,
    activeGenerationId: input.state.activeGenerationId,
    lastCommittedOperationId: input.state.lastCommittedOperationId,
    updatedAt: input.now,
    profiles: {
      ...input.state.profiles,
      [input.profileId]: {
        ...profile,
        apply: {
          kind: 'recovery_required',
          generationId: input.generationId,
          reason: input.reason,
        },
      },
    },
  };
}

export interface RestartDecision {
  readonly required: boolean;
  readonly reason: string;
}

/**
 * TUN changes need a core restart; a reload cannot re-initialize the device.
 * Everything else is applied by reload.
 */
export function candidateRequiresRestart(
  previous: JsonMap | null,
  next: JsonMap,
): RestartDecision {
  const previousTun = previous === null ? undefined : previous['tun'];
  const nextTun = next['tun'];
  const same = JSON.stringify(previousTun) === JSON.stringify(nextTun);
  if (same) {
    return {
      required: false,
      reason: 'TUN settings unchanged; reload applies the candidate',
    };
  }
  return {
    required: true,
    reason:
      previous === null
        ? 'no previous generation to compare; TUN may need a fresh core'
        : 'TUN settings changed; reload cannot re-initialize TUN, restart required',
  };
}

/** Fields used as limited runtime evidence after an apply. */
export function matchedFieldNames(fingerprint: Fingerprint): readonly string[] {
  const names: string[] = [];
  if (fingerprint.mode !== undefined) names.push('mode');
  if (fingerprint.mixedPort !== undefined) names.push('mixed-port');
  if (fingerprint.port !== undefined) names.push('port');
  if (fingerprint.socksPort !== undefined) names.push('socks-port');
  return names;
}

/** Fingerprint helper re-exported so adapters share one definition. */
export { fingerprintFromMapping };
