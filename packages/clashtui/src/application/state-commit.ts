/**
 * Atomic, revision-checked state-only mutations.
 *
 * Used for profile creation/rename/removal/source edits and binding changes
 * that do not move the runtime pointer. The publish gate and state lock are
 * taken in the documented order; pending journals block the mutation.
 */

import { writeAtomicDetailed, type AtomicIo } from '../config/atomic.js';
import { isOperationId } from '../config/ids.js';
import { PRIVATE_FILE_MODE, instancePaths } from '../config/instance.js';
import type { InstanceLockOptions } from '../config/publish-lock.js';
import {
  readStateV2,
  serializeStateV2,
  type ProfileRecordV2,
  type StateV2,
} from '../config/state-v2.js';
import { PublishGate } from '../config/publish-lock.js';
import { PublishConflictError } from './publish.js';
import { listPublishJournals } from './journal.js';

export interface StateChange {
  readonly profiles: Readonly<Record<string, ProfileRecordV2>>;
  readonly activeProfileId?: string | null;
  readonly activeGenerationId?: string | null;
}

export interface StateCommitRequest {
  readonly instanceRoot: string;
  readonly expectedRevision: number;
  readonly operationId: string;
  readonly change: (state: StateV2) => StateChange;
  readonly now?: string;
  readonly io?: AtomicIo;
  readonly lockOptions?: InstanceLockOptions;
}

export interface StateCommitResult {
  readonly previousState: StateV2;
  readonly state: StateV2;
  readonly durabilityWarnings: readonly string[];
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function commitStateChange(
  request: StateCommitRequest,
): Promise<StateCommitResult> {
  if (!isOperationId(request.operationId)) {
    throw new PublishConflictError(
      'invalid_precondition',
      `invalid operation ID ${JSON.stringify(request.operationId)}`,
    );
  }
  const paths = instancePaths(request.instanceRoot);
  const gate = await PublishGate.open(paths.locksDir, request.lockOptions ?? {});
  try {
    return await gate.withStateLock(async () => {
      const pending = listPublishJournals(request.instanceRoot).filter(
        (journal) => journal.operationId !== request.operationId,
      );
      if (pending.length > 0) {
        throw new PublishConflictError(
          'recovery_required',
          `unresolved publish journal(s) ${pending
            .map((journal) => journal.operationId)
            .join(', ')} block this state change`,
        );
      }
      const previous = readStateV2(paths.currentStateFile);
      if (previous === undefined) {
        throw new PublishConflictError(
          'state_missing',
          `authoritative state ${paths.currentStateFile} is missing`,
        );
      }
      if (previous.revision !== request.expectedRevision) {
        throw new PublishConflictError(
          'revision_conflict',
          `expected revision ${String(request.expectedRevision)} but the state is at ${String(previous.revision)}`,
        );
      }
      const change = request.change(previous);
      const next: StateV2 = {
        schemaVersion: 2,
        revision: previous.revision + 1,
        activeProfileId:
          change.activeProfileId === undefined
            ? previous.activeProfileId
            : change.activeProfileId,
        activeGenerationId:
          change.activeGenerationId === undefined
            ? previous.activeGenerationId
            : change.activeGenerationId,
        lastCommittedOperationId: request.operationId,
        updatedAt: request.now ?? new Date().toISOString(),
        profiles: change.profiles,
      };
      let text: string;
      try {
        text = serializeStateV2(next);
      } catch (error) {
        throw new PublishConflictError(
          'invalid_precondition',
          `refusing to commit an invalid state: ${messageOf(error)}`,
          { cause: error },
        );
      }
      const written = writeAtomicDetailed(paths.currentStateFile, text, {
        defaultMode: PRIVATE_FILE_MODE,
        ...(request.io === undefined ? {} : { io: request.io }),
      });
      return {
        previousState: previous,
        state: next,
        durabilityWarnings:
          written.durabilityWarning === null ? [] : [written.durabilityWarning],
      };
    });
  } finally {
    gate.release();
  }
}
