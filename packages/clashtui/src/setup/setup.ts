/**
 * Explicit new-instance setup (task 8.1).
 *
 * Ordinary reads are side-effect free. A plan is a reviewable, fingerprinted
 * description; apply only fills in missing pieces, so an interrupted setup can
 * resume without resetting data, and an already initialized instance is reused.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { writeAtomicDetailed } from '../config/atomic.js';
import { sha256Hex } from '../application/generation.js';
import {
  ensurePrivateDir,
  instancePaths,
  parseInstance,
  readInstance,
  serializeInstance,
  INSTANCE_SCHEMA_VERSION,
  type InstanceBackend,
  type InstanceRecord,
} from '../config/instance.js';
import {
  emptyStateV2,
  readStateV2,
  serializeStateV2,
} from '../config/state-v2.js';
import { isInstanceId } from '../config/ids.js';

export class SetupError extends Error {
  readonly code:
    | 'invalid_plan'
    | 'stale_plan'
    | 'target_not_empty'
    | 'state_corrupt'
    | 'instance_corrupt'
    | 'already_initialized';
  constructor(code: SetupError['code'], message: string) {
    super(message);
    this.name = 'SetupError';
    this.code = code;
  }
}

export type SetupStepStatus = 'complete' | 'pending' | 'missing' | 'corrupt';

export interface SetupStep {
  readonly id: string;
  readonly status: SetupStepStatus;
  readonly detail: string;
}

export interface SetupStatus {
  readonly initialized: boolean;
  readonly instanceRoot: string;
  readonly steps: readonly SetupStep[];
}

export interface NewInstancePlan {
  readonly kind: 'new';
  readonly planId: string;
  readonly fingerprint: string;
  readonly target: string;
  readonly instance: InstanceRecord;
  readonly steps: readonly string[];
  readonly blockers: readonly string[];
}

export interface SetupDeps {
  readonly now?: () => Date;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const PRIVATE_DIRS = [
  'state',
  'profiles',
  'generations',
  'runtime',
  'operations',
  'transactions',
  'logs',
  'run',
  'locks',
  'bin',
  'backups',
  'backups/migration',
];

function fingerprintOf(target: string): string {
  const paths = instancePaths(target);
  const parts: string[] = [];
  for (const [label, path] of [
    ['instance', paths.instanceFile],
    ['state', paths.currentStateFile],
  ] as const) {
    parts.push(
      existsSync(path)
        ? `${label}:${sha256Hex(readFileSync(path))}`
        : `${label}:missing`,
    );
  }
  for (const dir of ['profiles', 'generations'] as const) {
    const path = join(target, dir);
    parts.push(
      existsSync(path)
        ? `${dir}:${readdirSync(path).sort().join(',')}`
        : `${dir}:missing`,
    );
  }
  return sha256Hex(parts.join('\n'));
}

export class SetupService {
  readonly instanceRoot: string;
  private readonly now: () => Date;

  constructor(instanceRoot: string, deps: SetupDeps = {}) {
    this.instanceRoot = instanceRoot;
    this.now = deps.now ?? (() => new Date());
  }

  /** Pure read: never creates the instance directory or its files. */
  status(): SetupStatus {
    const paths = instancePaths(this.instanceRoot);
    const steps: SetupStep[] = [];
    let instance: InstanceRecord | undefined;
    try {
      instance = readInstance(paths.instanceFile);
    } catch (error) {
      steps.push({
        id: 'instance',
        status: 'corrupt',
        detail: messageOf(error),
      });
    }
    if (instance === undefined && steps.length === 0) {
      steps.push({
        id: 'instance',
        status: 'missing',
        detail: 'instance.json is missing',
      });
    } else if (instance !== undefined) {
      steps.push({
        id: 'instance',
        status: 'complete',
        detail: `${instance.instanceId} (${instance.backend})`,
      });
    }
    let state;
    try {
      state = readStateV2(paths.currentStateFile);
    } catch (error) {
      steps.push({ id: 'state', status: 'corrupt', detail: messageOf(error) });
    }
    if (state === undefined && !steps.some((step) => step.id === 'state')) {
      steps.push({
        id: 'state',
        status: 'missing',
        detail: 'state/current.json is missing',
      });
    } else if (state !== undefined) {
      steps.push({
        id: 'state',
        status: 'complete',
        detail: `revision ${String(state.revision)}`,
      });
    }
    const corePath = join(paths.binDir, 'current', 'mihomo');
    steps.push({
      id: 'core',
      status: existsSync(corePath) ? 'complete' : 'pending',
      detail: existsSync(corePath)
        ? 'a core binary is installed'
        : 'no core binary is installed yet',
    });
    const profiles = existsSync(paths.profilesDir)
      ? readdirSync(paths.profilesDir).filter((name) => name.startsWith('prof_'))
      : [];
    steps.push({
      id: 'profiles',
      status: profiles.length > 0 ? 'complete' : 'pending',
      detail: `${String(profiles.length)} profile(s)`,
    });
    return {
      initialized:
        instance !== undefined && state !== undefined,
      instanceRoot: this.instanceRoot,
      steps,
    };
  }

  planNew(input: {
    readonly instanceId: string;
    readonly user: string;
    readonly backend: InstanceBackend;
    readonly services: { readonly manager: string; readonly core: string };
    readonly endpoints: { readonly controller: string; readonly mixedPort: number };
  }): NewInstancePlan {
    if (!isInstanceId(input.instanceId)) {
      throw new SetupError(
        'invalid_plan',
        `invalid instance ID ${JSON.stringify(input.instanceId)}`,
      );
    }
    const instance = parseInstance({
      schemaVersion: INSTANCE_SCHEMA_VERSION,
      instanceId: input.instanceId,
      user: input.user,
      backend: input.backend,
      services: input.services,
      endpoints: input.endpoints,
      createdAt: this.now().toISOString(),
    });
    const paths = instancePaths(this.instanceRoot);
    const blockers: string[] = [];
    const steps: string[] = [];
    const existingInstance = (() => {
      try {
        return readInstance(paths.instanceFile);
      } catch {
        return undefined;
      }
    })();
    const existingState = (() => {
      try {
        return readStateV2(paths.currentStateFile);
      } catch {
        return undefined;
      }
    })();
    if (existingInstance !== undefined) {
      if (existingInstance.instanceId !== instance.instanceId) {
        throw new SetupError(
          'already_initialized',
          `target already contains instance ${existingInstance.instanceId}; choose its directory or a new empty target`,
        );
      }
      steps.push('reuse the verified instance.json');
    } else {
      steps.push('create instance.json');
    }
    if (existingState !== undefined) {
      steps.push(`reuse state at revision ${String(existingState.revision)}`);
    } else if (existsSync(paths.currentStateFile)) {
      blockers.push('state/current.json exists but is not readable; repair or inspect it first');
    } else {
      const profiles = existsSync(paths.profilesDir)
        ? readdirSync(paths.profilesDir)
        : [];
      if (profiles.length > 0) {
        blockers.push(
          'profile directories exist without an authoritative state; migrate or remove them explicitly',
        );
      }
      steps.push('create empty schema-v2 state');
    }
    steps.push('create private instance directories');
    const fingerprint = fingerprintOf(this.instanceRoot);
    const planId = sha256Hex(
      JSON.stringify({
        kind: 'new',
        target: this.instanceRoot,
        instance,
        fingerprint,
      }),
    );
    return {
      kind: 'new',
      planId,
      fingerprint,
      target: this.instanceRoot,
      instance,
      steps,
      blockers,
    };
  }

  /** Apply a reviewed plan; only missing files/directories are created. */
  apply(plan: NewInstancePlan): {
    readonly created: boolean;
    readonly reused: boolean;
    readonly state: ReturnType<typeof readStateV2>;
  } {
    if (plan.kind !== 'new' || plan.target !== this.instanceRoot) {
      throw new SetupError('invalid_plan', 'this plan targets another directory');
    }
    if (plan.blockers.length > 0) {
      throw new SetupError(
        'target_not_empty',
        `plan has blockers: ${plan.blockers.join('; ')}`,
      );
    }
    if (fingerprintOf(this.instanceRoot) !== plan.fingerprint) {
      throw new SetupError(
        'stale_plan',
        'the target changed after planning; create a new plan',
      );
    }
    const paths = instancePaths(this.instanceRoot);
    let created = false;
    for (const dir of PRIVATE_DIRS) {
      ensurePrivateDir(join(this.instanceRoot, dir));
    }
    if (!existsSync(paths.instanceFile)) {
      writeAtomicDetailed(
        paths.instanceFile,
        serializeInstance(plan.instance),
        { defaultMode: 0o600 },
      );
      created = true;
    }
    if (!existsSync(paths.currentStateFile)) {
      const now = this.now().toISOString();
      writeAtomicDetailed(
        paths.currentStateFile,
        serializeStateV2(emptyStateV2(now)),
        { defaultMode: 0o600 },
      );
      created = true;
    }
    const state = readStateV2(paths.currentStateFile);
    if (state === undefined) {
      throw new SetupError('state_corrupt', 'state was not readable after setup');
    }
    return { created, reused: !created, state };
  }
}
