/**
 * Explicit new-instance setup (task 8.1).
 *
 * Ordinary reads are side-effect free. A plan is a reviewable, fingerprinted
 * description; apply only fills in missing pieces, so an interrupted setup can
 * resume without resetting data, and an already initialized instance is reused.
 */

import { randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  realpathSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import YAML from 'yaml';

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
    | 'runtime_pointer_invalid'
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
  for (const path of [paths.runtimeCurrent, join(paths.runtimeDir, 'bootstrap.yaml')]) {
    try {
      const stats = lstatSync(path);
      parts.push(
        stats.isSymbolicLink()
          ? `runtime-link:${path}:${readlinkSync(path)}`
          : stats.isFile()
            ? `runtime-file:${path}:${sha256Hex(readFileSync(path))}`
            : `runtime-other:${path}:${String(stats.mode)}`,
      );
    } catch (error) {
      parts.push(
        `${path}:${(error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable'}`,
      );
    }
  }
  try {
    const runtimeStats = lstatSync(paths.runtimeCurrent);
    if (runtimeStats.isFile() && !runtimeStats.isSymbolicLink()) {
      parts.push(`runtime-backup-target:${runtimeBackupPath(target)}`);
    }
  } catch (error) {
    parts.push(`runtime-backup-target:unavailable:${(error as NodeJS.ErrnoException).code ?? 'unknown'}`);
  }
  return sha256Hex(parts.join('\n'));
}

interface RuntimeConfigInspection {
  readonly state: 'complete' | 'pending' | 'corrupt';
  readonly detail: string;
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validSecret(value: unknown): value is string {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= 512
    && !/[\u0000-\u001f\u007f-\u009f]/.test(value);
}

function inspectConfig(path: string, instance: InstanceRecord): RuntimeConfigInspection {
  let parsed: unknown;
  try {
    parsed = YAML.parse(readFileSync(path, 'utf8'));
  } catch {
    return { state: 'corrupt', detail: `runtime config ${path} is not valid YAML` };
  }
  if (!isMapping(parsed)) {
    return { state: 'corrupt', detail: `runtime config ${path} is not a YAML mapping` };
  }
  if (parsed['external-controller'] !== instance.endpoints.controller) {
    return {
      state: 'corrupt',
      detail: `runtime config ${path} does not use the instance controller endpoint`,
    };
  }
  if (!validSecret(parsed['secret'])) {
    return {
      state: 'corrupt',
      detail: `runtime config ${path} has no controller secret; stop the launcher and add one before starting it again`,
    };
  }
  return { state: 'complete', detail: `runtime/current points to ${path}` };
}

function inspectRuntimePointer(
  instanceRoot: string,
  instance: InstanceRecord | undefined,
  activeGenerationId: string | null | undefined,
): RuntimeConfigInspection {
  const current = instancePaths(instanceRoot).runtimeCurrent;
  let currentStats;
  try {
    currentStats = lstatSync(current);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      return { state: 'corrupt', detail: `cannot inspect ${current}: ${messageOf(error)}` };
    }
    if (activeGenerationId !== null && activeGenerationId !== undefined) {
      return {
        state: 'corrupt',
        detail: `runtime/current is missing while generation ${activeGenerationId} is active`,
      };
    }
    return {
      state: 'pending',
      detail: 'create runtime/bootstrap.yaml with the selected loopback endpoints and a private controller secret, then link runtime/current to it',
    };
  }
  if (!currentStats.isSymbolicLink()) {
    if (activeGenerationId === null || activeGenerationId === undefined) {
      return {
        state: 'pending',
        detail: `preserve the regular file at ${current} as ${runtimeBackupPath(instanceRoot)} and create a private bootstrap config`,
      };
    }
    return {
      state: 'corrupt',
      detail: `${current} is a regular file, but this path must be a symlink; preserve it before rerunning setup`,
    };
  }
  let target: string;
  try {
    target = realpathSync(resolve(dirname(current), readlinkSync(current)));
  } catch (error) {
    return { state: 'corrupt', detail: `runtime/current is a dangling or unreadable symlink: ${messageOf(error)}` };
  }
  const pathFromRoot = relative(resolve(instanceRoot), target);
  if (pathFromRoot === '' || pathFromRoot.startsWith('..') || isAbsolute(pathFromRoot)) {
    return { state: 'corrupt', detail: 'runtime/current points outside the managed instance' };
  }
  try {
    if (!statSync(target).isFile()) {
      return { state: 'corrupt', detail: 'runtime/current does not point to a regular config file' };
    }
  } catch (error) {
    return { state: 'corrupt', detail: `runtime/current target is unavailable: ${messageOf(error)}` };
  }
  if (instance === undefined) {
    return { state: 'corrupt', detail: 'instance.json is required to validate runtime/current' };
  }
  const config = inspectConfig(target, instance);
  if (
    config.state === 'corrupt' &&
    target === resolve(instanceRoot, 'runtime', 'bootstrap.yaml') &&
    (activeGenerationId === null || activeGenerationId === undefined) &&
    config.detail.includes('has no controller secret')
  ) {
    return {
      state: 'pending',
      detail: `generate a private controller secret in ${target} before starting the core`,
    };
  }
  return config;
}

function runtimeBackupPath(instanceRoot: string): string {
  const runtimeDir = instancePaths(instanceRoot).runtimeDir;
  const stem = join(runtimeDir, 'current.mihomo-default.bak');
  for (let index = 0; ; index += 1) {
    const candidate = index === 0 ? stem : `${stem}.${String(index)}`;
    try {
      lstatSync(candidate);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return candidate;
      throw error;
    }
  }
}

function preserveRegularRuntimeFile(instanceRoot: string): string {
  const current = instancePaths(instanceRoot).runtimeCurrent;
  const mode = statSync(current).mode & 0o777;
  const bytes = readFileSync(current);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const backup = runtimeBackupPath(instanceRoot);
    try {
      writeAtomicDetailed(backup, bytes, { mode, noReplace: true });
    } catch (error) {
      try {
        lstatSync(backup);
        continue;
      } catch {
        throw new SetupError(
          'runtime_pointer_invalid',
          `could not preserve ${current}: ${messageOf(error)}`,
        );
      }
    }
    try {
      unlinkSync(current);
    } catch (error) {
      throw new SetupError(
        'runtime_pointer_invalid',
        `preserved the original config at ${backup}, but could not clear the reserved runtime/current path: ${messageOf(error)}`,
      );
    }
    return backup;
  }
  throw new SetupError('runtime_pointer_invalid', `could not find an unused backup path for ${current}`);
}

function ensureBootstrapFile(path: string, instance: InstanceRecord): void {
  let parsed: unknown;
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.isSymbolicLink()) {
      throw new SetupError('runtime_pointer_invalid', `bootstrap config is not a regular file: ${path}`);
    }
    parsed = YAML.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      if (error instanceof SetupError) throw error;
      throw new SetupError('runtime_pointer_invalid', `cannot read bootstrap config ${path}: ${messageOf(error)}`);
    }
  }
  if (parsed === undefined) {
    const initial = {
      'mixed-port': instance.endpoints.mixedPort,
      'external-controller': instance.endpoints.controller,
      secret: randomBytes(32).toString('hex'),
    };
    writeAtomicDetailed(path, YAML.stringify(initial), { defaultMode: 0o600, noReplace: true });
    return;
  }
  if (!isMapping(parsed)) {
    throw new SetupError('runtime_pointer_invalid', `bootstrap config ${path} is not a YAML mapping`);
  }
  if (
    parsed['external-controller'] !== undefined &&
    parsed['external-controller'] !== instance.endpoints.controller
  ) {
    throw new SetupError('runtime_pointer_invalid', `bootstrap config ${path} uses a different controller endpoint`);
  }
  if (
    parsed['mixed-port'] !== undefined &&
    parsed['mixed-port'] !== instance.endpoints.mixedPort
  ) {
    throw new SetupError('runtime_pointer_invalid', `bootstrap config ${path} uses a different mixed port`);
  }
  parsed['external-controller'] = instance.endpoints.controller;
  parsed['mixed-port'] = instance.endpoints.mixedPort;
  if (!validSecret(parsed['secret'])) parsed['secret'] = randomBytes(32).toString('hex');
  writeAtomicDetailed(path, YAML.stringify(parsed), { mode: 0o600, rejectSymlink: true });
}

function createBootstrapRuntime(
  instanceRoot: string,
  instance: InstanceRecord,
  activeGenerationId: string | null,
): string | null {
  const paths = instancePaths(instanceRoot);
  const inspection = inspectRuntimePointer(instanceRoot, instance, activeGenerationId);
  if (inspection.state === 'complete') return null;
  if (inspection.state === 'corrupt') {
    throw new SetupError('runtime_pointer_invalid', inspection.detail);
  }
  if (activeGenerationId !== null) {
    throw new SetupError(
      'runtime_pointer_invalid',
      `cannot create a bootstrap config while generation ${activeGenerationId} is active`,
    );
  }

  let currentStats;
  try {
    currentStats = lstatSync(paths.runtimeCurrent);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const preservedFile = currentStats?.isFile() && !currentStats.isSymbolicLink()
    ? preserveRegularRuntimeFile(instanceRoot)
    : null;

  const bootstrapPath = join(paths.runtimeDir, 'bootstrap.yaml');
  ensureBootstrapFile(bootstrapPath, instance);
  if (currentStats?.isSymbolicLink()) {
    // The only repairable link is the no-profile bootstrap that lacked a secret.
    return null;
  }
  try {
    symlinkSync('bootstrap.yaml', paths.runtimeCurrent);
  } catch (error) {
    const afterRace = inspectRuntimePointer(instanceRoot, instance, activeGenerationId);
    if (afterRace.state === 'complete') return null;
    throw new SetupError(
      'runtime_pointer_invalid',
      `could not create runtime/current: ${messageOf(error)}`,
    );
  }
  return preservedFile;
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
    const runtime = inspectRuntimePointer(
      this.instanceRoot,
      instance,
      state?.activeGenerationId,
    );
    steps.push({ id: 'runtime', status: runtime.state, detail: runtime.detail });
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
    const runtime = inspectRuntimePointer(
      this.instanceRoot,
      existingInstance ?? instance,
      existingState?.activeGenerationId,
    );
    if (runtime.state === 'corrupt') {
      blockers.push(runtime.detail);
    } else if (runtime.state === 'complete') {
      steps.push('reuse the verified runtime/current config pointer');
    } else {
      steps.push(runtime.detail);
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
    readonly preservedRuntimeFile: string | null;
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
    const instance = readInstance(paths.instanceFile);
    if (instance === undefined) {
      throw new SetupError('instance_corrupt', 'instance was not readable after setup');
    }
    const preservedRuntimeFile = createBootstrapRuntime(this.instanceRoot, instance, state.activeGenerationId);
    return { created, reused: !created, state, preservedRuntimeFile };
  }
}
