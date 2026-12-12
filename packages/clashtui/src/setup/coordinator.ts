/**
 * Local first-run setup coordinator.
 *
 * It composes the operations that already exist — `SetupService` for the
 * versioned instance, `CoreMaintenance` for a verified core, and
 * `units.ts`/`BackgroundService` for the two independent service roles — behind
 * one entry that works *before* a daemon exists. Calling the IPC setup/core/
 * service commands in sequence was rejected (see design.md) because a fresh
 * machine has no manager to ask yet.
 *
 * The contract the spec holds it to:
 *  - `plan()` is read-only; nothing is created, downloaded or registered.
 *  - `apply()` refuses to act at all until the caller confirms the plan.
 *  - every privileged action is a fixed argv list shown in the plan up front.
 *  - a step is skipped when the finished state is verified, so an interrupted
 *    setup resumes instead of resetting an existing instance.
 *  - TUN, system proxy, unrelated services and existing files are never touched.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { instancePaths, readInstance } from '../config/instance.js';
import type { CoreBackend, InstanceBackend, InstanceRecord } from '../config/instance.js';
import { CoreMaintenance } from '../core/maintenance.js';
import type {
  CoreMaintenanceResult,
  CoreServiceControl,
} from '../core/maintenance.js';
import type { CoreChannel, ReleaseInfo } from '../core/release.js';
import { newOperationEpoch, newOperationId } from '../config/ids.js';
import { runProcess } from '../config/process.js';
import { validateCandidate } from '../extensions/validate.js';
import {
  renderOpenRcService,
  renderSystemdUnit,
  serviceInstallCommands,
} from '../service/units.js';
import { foregroundServiceStatus } from '../service/foreground.js';
import { SetupService } from './setup.js';
import { legacyArtifactsIn, probePort, readOwnership, runCommand } from './preflight.js';
import type { HostReport, OwnershipProbe, PortState } from './preflight.js';
import { detectHost } from './preflight.js';
import type { PreflightDeps } from './preflight.js';

export type CoordinatorStepId =
  | 'preflight'
  | 'instance'
  | 'runtime'
  | 'core'
  | 'managerUnit'
  | 'coreUnit';

export type CoordinatorStepStatus =
  | 'complete'
  | 'manual'
  | 'pending'
  | 'blocked'
  | 'declined'
  | 'failed';

export interface CoordinatorStep {
  readonly id: CoordinatorStepId;
  readonly label: string;
  readonly status: CoordinatorStepStatus;
  readonly detail: string;
  readonly privileged: boolean;
  /** Exact argv for every privileged action this step will take. */
  readonly commands?: readonly (readonly string[])[];
}

export interface SetupRequest {
  readonly user: string;
  readonly backend: InstanceBackend;
  readonly managerService: string;
  readonly coreService: string;
  readonly controllerPort: number;
  readonly mixedPort: number;
  readonly channel: CoreChannel;
  /** Provided by the caller (or fetched once, read-only) so the plan is concrete. */
  readonly release?: ReleaseInfo;
  readonly checksums?: Readonly<Record<string, string>>;
}

export interface PlannedUnit {
  readonly role: 'manager' | 'core';
  readonly service: string;
  /** Where the unit file is installed; privileged, so it needs root. */
  readonly path: string;
  /** The exact rendered unit that will be installed. */
  readonly text: string;
}

/** A host fact that stops this plan; a port conflict can be resolved by the user. */
export type SetupConflict =
  | {
      readonly kind: 'port';
      readonly label: 'controller' | 'mixed';
      readonly port: number;
      readonly state: PortState;
      readonly detail: string;
    }
  | { readonly kind: 'service'; readonly unit: string; readonly detail: string };

export interface SetupPlan {
  readonly target: string;
  readonly host: HostReport;
  readonly user: string;
  readonly backend: InstanceBackend;
  readonly services: { readonly manager: string; readonly core: string };
  readonly endpoints: { readonly controller: string; readonly mixedPort: number };
  readonly core: { readonly channel: CoreChannel; readonly version: string | null; readonly installedVersion: string | null };
  readonly units: readonly PlannedUnit[];
  readonly steps: readonly CoordinatorStep[];
  readonly blockers: readonly string[];
  /** The conflicts behind those blockers, kept structured so a caller can re-plan. */
  readonly conflicts: readonly SetupConflict[];
  /** Recheck requested listener ports immediately before the first write. */
  readonly portPreflightRequired: boolean;
  readonly privilegedCommands: readonly (readonly string[])[];
}

export interface SetupResult {
  readonly complete: boolean;
  readonly steps: readonly CoordinatorStep[];
  readonly unfinished: readonly CoordinatorStepId[];
  readonly instanceReady: boolean;
  readonly coreReady: boolean;
  readonly servicesRegistered: boolean;
}

export interface CommandOutcome {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Where the plan's core version comes from, and how it is fetched. */
export interface CoreInstallSource {
  readonly release: ReleaseInfo;
  readonly checksums: Readonly<Record<string, string>>;
  readonly download: (url: string) => Promise<Uint8Array>;
  readonly service?: CoreServiceControl;
  readonly arch?: string;
}

export interface CoordinatorDeps {
  readonly now?: () => Date;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly preflight?: PreflightDeps;
  readonly host?: HostReport;
  readonly newInstanceId?: () => string;
  readonly operationId?: () => string;
  readonly run?: (argv: readonly string[]) => Promise<CommandOutcome>;
  readonly ownership?: (unit: string) => Promise<OwnershipProbe>;
  readonly portState?: (port: number) => Promise<PortState>;
  readonly core?: (root: string) => CoreMaintenance;
  /** Supplied by the caller so planning stays offline and tests stay hermetic. */
  readonly coreSource?: () => Promise<CoreInstallSource>;
  /** Optional user-facing progress for the confirmed, potentially slow stages. */
  readonly progress?: (message: string) => void;
  readonly stage?: (name: string, text: string) => string;
  readonly serviceRoot?: (name: string) => string;
}

export class CoordinatorError extends Error {
  readonly code:
    | 'unsupported_host'
    | 'confirmation_required'
    | 'blocked'
    | 'administration_declined'
    | 'core_unavailable'
    | 'stage_failed';
  constructor(code: CoordinatorError['code'], message: string) {
    super(message);
    this.name = 'CoordinatorError';
    this.code = code;
  }
}

/**
 * The daemon executable that the manager unit runs.
 *
 * Resolved from this module rather than `process.argv[1]`, so a setup started
 * from the TUI, the installer or a manual run all register the same ExecStart.
 */
function daemonEntry(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '..', 'daemon', 'main.js');
}

const UNIT_PATHS: Record<CoreBackend, (name: string) => string> = {
  systemd: (name) => `/etc/systemd/system/${name}.service`,
  openrc: (name) => `/etc/init.d/${name}`,
};

const LABELS: Record<CoordinatorStepId, string> = {
  preflight: 'host preflight',
  instance: 'managed instance',
  runtime: 'runtime bootstrap',
  core: 'verified Mihomo core',
  managerUnit: 'manager service unit',
  coreUnit: 'Mihomo service unit',
};

/** True when a failed command is a refusal or an absent helper, not a crash. */
function isPrivilegeRefusal(outcome: CommandOutcome): boolean {
  return /password|not allowed|sudoers|permission denied|a terminal is required|operation not permitted/i.test(
    `${outcome.stdout}\n${outcome.stderr}`,
  );
}

export class SetupCoordinator {
  readonly target: string;
  private readonly deps: Required<Pick<CoordinatorDeps, 'now' | 'env'>> & CoordinatorDeps;

  constructor(target: string, deps: CoordinatorDeps = {}) {
    this.target = target;
    this.deps = {
      ...deps,
      now: deps.now ?? (() => new Date()),
      env: deps.env ?? (process.env as Record<string, string | undefined>),
    };
  }

  private setupService(): SetupService {
    return new SetupService(this.target, { now: this.deps.now });
  }

  /**
   * The core maintenance view for this target.
   *
   * The shipped default runs the real `-v` identity check and a candidate
   * config pre-check (`<core> -t`): without them an install would rest on the
   * digest alone, which is not what the guided-installation contract promises.
   */
  private core(endpoints?: SetupPlan['endpoints']): CoreMaintenance {
    if (this.deps.core !== undefined) return this.deps.core(this.target);
    return new CoreMaintenance(this.target, {
      runner: async (program, args) => {
        const result = await runProcess({ program, args, timeoutMs: 30_000 });
        return {
          exitCode: result.exitCode,
          stdout: result.stdout.toString('utf8'),
          stderr: result.stderr.toString('utf8'),
        };
      },
      ...(endpoints === undefined
        ? {}
        : { precheck: (binary: string) => this.precheckCandidate(binary, endpoints) }),
    });
  }

  /** `<candidate core> -t` against the endpoints this instance forces on every generation. */
  private async precheckCandidate(
    binary: string,
    endpoints: SetupPlan['endpoints'],
  ): Promise<void> {
    await validateCandidate(
      {
        'mixed-port': endpoints.mixedPort,
        'external-controller': endpoints.controller,
      },
      { binPath: binary, configDir: instancePaths(this.target).runtimeDir },
    );
  }

  /** The command a unit for this target runs; the two roles are separate by construction. */
  private unitCommand(
    role: 'manager' | 'core',
  ): { readonly program: string; readonly args: readonly string[] } {
    const paths = instancePaths(this.target);
    return role === 'manager'
      ? {
          // One argument, equals form: the same syntax the CLI and the daemon
          // require, so a unit written here cannot silently mean something else.
          program: process.execPath,
          args: [daemonEntry(), `--instance=${this.target}`],
        }
      : {
          program: `${paths.binCurrent}/mihomo`,
          args: ['-d', paths.runtimeDir, '-f', paths.runtimeCurrent],
        };
  }

  /** Render one role's unit. */
  private unitText(
    request: SetupRequest,
    role: 'manager' | 'core',
  ): string {
    if (request.backend === 'external') {
      throw new Error('external instances do not have native unit files');
    }
    const { program, args } = this.unitCommand(role);
    const serviceName = role === 'manager' ? request.managerService : request.coreService;
    const base = {
      role,
      serviceName,
      user: request.user,
      instanceRoot: this.target,
      args,
      description:
        role === 'manager'
          ? 'clashtui managed instance manager'
          : 'Mihomo core for a clashtui managed instance',
    };
    if (request.backend === 'systemd') {
      return renderSystemdUnit({
        ...base,
        execPath: program,
        ...(this.deps.env['XDG_RUNTIME_DIR'] === undefined
          ? {}
          : { runtimeDir: this.deps.env['XDG_RUNTIME_DIR'] }),
      });
    }
    return renderOpenRcService({ ...base, execPath: program });
  }

  /**
   * True when an already-installed unit runs exactly what this plan would run.
   *
   * A same-named unit that is enabled and active proves nothing on its own: it
   * may be another instance's core, and treating it as "already done" would
   * silently adopt it.
   */
  private runsThisInstance(
    execStart: string,
    role: 'manager' | 'core',
  ): boolean {
    if (execStart === '') return false;
    const { program, args } = this.unitCommand(role);
    return [program, ...args].every((token) => execStart.includes(token));
  }

  /** The one place an instance plan is built, so plan() and apply() cannot drift. */
  private newInstancePlan(input: {
    readonly user: string;
    readonly backend: InstanceBackend;
    readonly services: { readonly manager: string; readonly core: string };
    readonly endpoints: { readonly controller: string; readonly mixedPort: number };
  }) {
    return this.setupService().planNew({
      instanceId: this.plannedInstanceId(this.existingInstance()),
      user: input.user,
      backend: input.backend,
      services: { manager: input.services.manager, core: input.services.core },
      endpoints: {
        controller: input.endpoints.controller,
        mixedPort: input.endpoints.mixedPort,
      },
    });
  }

  /**
   * The instance the target already carries, or null.
   *
   * A rerun happens in a new process, so the id generated for this run cannot be
   * the identity check; the directory's own record is.
   */
  private existingInstance(): InstanceRecord | null {
    try {
      return readInstance(instancePaths(this.target).instanceFile) ?? null;
    } catch {
      return null;
    }
  }

  /** The identity to plan against: the recorded one when there is one. */
  private plannedInstanceId(existing: InstanceRecord | null): string {
    return (
      existing?.instanceId ??
      this.deps.newInstanceId?.() ??
      'inst_000000000000000000000000'
    );
  }

  /** Ways the request disagrees with what is already on disk, empty when it agrees. */
  private recordedDifferences(existing: InstanceRecord, request: SetupRequest): string[] {
    const controller = `127.0.0.1:${String(request.controllerPort)}`;
    const differences: string[] = [];
    if (existing.user !== request.user) differences.push(`run user '${existing.user}'`);
    if (existing.backend !== request.backend) differences.push(`backend '${existing.backend}'`);
    if (existing.services.manager !== request.managerService) {
      differences.push(`manager service '${existing.services.manager}'`);
    }
    if (existing.services.core !== request.coreService) {
      differences.push(`core service '${existing.services.core}'`);
    }
    if (existing.endpoints.controller !== controller) {
      differences.push(`controller '${existing.endpoints.controller}'`);
    }
    if (existing.endpoints.mixedPort !== request.mixedPort) {
      differences.push(`mixed port ${String(existing.endpoints.mixedPort)}`);
    }
    return differences;
  }

  /**
   * Read-only: detect the host, plan the instance, and report the exact
   * privileged commands registration will need. Creates and downloads nothing.
   */
  async plan(request: SetupRequest): Promise<SetupPlan> {
    const host =
      this.deps.host ?? (await detectHost({ ...(this.deps.preflight ?? {}), env: this.deps.env }));
    const existing = this.existingInstance();
    const instancePlan = this.newInstancePlan({
      user: request.user,
      backend: request.backend,
      services: { manager: request.managerService, core: request.coreService },
      endpoints: {
        controller: `127.0.0.1:${String(request.controllerPort)}`,
        mixedPort: request.mixedPort,
      },
    });

    const blockers = [...instancePlan.blockers];
    const conflicts: SetupConflict[] = [];
    const steps: CoordinatorStep[] = [];
    const units: PlannedUnit[] = [];

    steps.push({
      id: 'preflight',
      label: LABELS.preflight,
      status: host.supported ? 'complete' : 'blocked',
      privileged: false,
      detail: host.supported
        ? `${host.platform} ${host.arch}, ${host.serviceManager}, Node ${host.nodeVersion}, npm ${host.npmVersion}`
        : `unsupported: ${host.missing.join(', ')}`,
    });
    if (!host.supported) {
      blockers.push(...host.missing.map((code) => `requirement not met: ${code}`));
    }

    const status = this.setupService().status();
    const instanceStep = status.steps.find((step) => step.id === 'instance');
    // Only the target itself decides: retired files elsewhere on the host are reported
    // by setup, they do not block an instance built in a separate directory.
    const legacy = legacyArtifactsIn(this.target);
    if (legacy.length > 0) {
      // The old runtime's files stay exactly where they are; the managed tree starts elsewhere.
      blockers.push(
        `${this.target} holds retired-runtime files (${legacy.join(', ')}); choose another instance directory — they are not imported, changed or deleted`,
      );
    }
    const differences = existing === null ? [] : this.recordedDifferences(existing, request);
    if (differences.length > 0) {
      // Reusing a directory must not rewrite it: the recorded instance decides.
      blockers.push(
        `${this.target} already records ${differences.join(', ')}; keep those values or choose another directory`,
      );
    }
    steps.push({
      id: 'instance',
      label: LABELS.instance,
      status: differences.length > 0 || legacy.length > 0
        ? 'blocked'
        : instanceStep?.status === 'complete'
          ? 'complete'
          : 'pending',
      privileged: false,
      detail: legacy.length > 0
        ? `retired-runtime files present: ${legacy.join(', ')}`
        : differences.length > 0
        ? `instance.json disagrees with this request: ${differences.join(', ')}`
        : instanceStep?.status === 'complete'
          ? `reusing the verified instance at ${this.target}`
          : `create ${this.target} (instance.json, empty schema-v2 state, private directories)`,
    });

    const runtimeStep = status.steps.find((step) => step.id === 'runtime');
    if (runtimeStep?.status === 'corrupt') blockers.push(runtimeStep.detail);
    steps.push({
      id: 'runtime',
      label: LABELS.runtime,
      status: runtimeStep?.status === 'complete'
        ? 'complete'
        : runtimeStep?.status === 'corrupt'
          ? 'blocked'
          : 'pending',
      privileged: false,
      detail: runtimeStep?.status === 'complete'
        ? runtimeStep.detail
        : runtimeStep?.detail ?? 'create the private bootstrap config before the core starts',
    });

    const coreStatus = this.core().status();
    if (!coreStatus.installed && request.release === undefined) {
      blockers.push('no core is installed and no release was supplied to plan against');
      steps.push({
        id: 'core',
        label: LABELS.core,
        status: 'blocked',
        privileged: false,
        detail: 'a release, its checksums and a download source are required',
      });
    } else {
      steps.push({
        id: 'core',
        label: LABELS.core,
        status: coreStatus.installed ? 'complete' : 'pending',
        privileged: false,
        detail: coreStatus.installed
          ? `core ${String(coreStatus.version)} already installed via the verified path`
          : `install ${String(request.release?.tag ?? 'the selected stable')} (${request.channel}) with trusted-digest verification and a candidate config pre-check; ${request.backend === 'external' ? 'the foreground launcher starts it' : 'the core unit starts it'}`,
      });
    }

    let coreUnitServesThisInstance = false;
    let instanceServiceRunning = false;
    for (const [role, id] of [
      ['manager', 'managerUnit'],
      ['core', 'coreUnit'],
    ] as const) {
      const serviceName = role === 'manager' ? request.managerService : request.coreService;
      if (request.backend === 'external') {
        steps.push({
          id,
          label: id === 'managerUnit' ? 'foreground manager' : 'foreground core',
          status: 'manual',
          privileged: false,
          detail: 'setup did not start or register this process; use the launcher command shown below and add it to the environment startup entry for reboot recovery',
        });
        continue;
      }
      const unit = `${serviceName}.service`;
      const probe = this.deps.ownership
        ? await this.deps.ownership(unit)
        : await readOwnership(unit, async (argv) => {
            const outcome = await runCommand(argv);
            return { code: outcome.code ?? 1, stdout: outcome.stdout };
          });
      // `serviceInstallCommands` yields the bare, unprivileged argv and leaves
      // the elevation to its caller (BackgroundService adds `sudo -n`); the plan
      // must show the command exactly as it will run.
      const backend = request.backend;
      const unitPath = UNIT_PATHS[backend](serviceName);
      units.push({ role, service: serviceName, path: unitPath, text: this.unitText(request, role) });
      const installCommands = [
        [
          'sudo',
          'install',
          '-m',
          '0644',
          '-o',
          'root',
          '-g',
          'root',
          `<staged ${role} unit>`,
          unitPath,
        ],
        ...serviceInstallCommands(backend, serviceName).map((argv) => [
          'sudo',
          ...argv,
        ]),
      ];
      let status: CoordinatorStepStatus = 'pending';
      let detail = `register the ${role} unit ${unit} and start it`;
      if (probe.kind === 'absent') {
        // Nothing owns the name yet: registration is ours to do.
      } else if (probe.kind === 'unknown') {
        // A probe that could not answer is not an answer: registering here
        // would overwrite whatever holds the name.
        status = 'blocked';
        detail = `${unit} could not be checked (${probe.reason}); nothing is registered over an owner this setup cannot identify`;
        blockers.push(`${unit} ownership could not be determined: ${probe.reason}`);
        conflicts.push({ kind: 'service', unit, detail });
      } else if (probe.ownership.ambiguous) {
        status = 'blocked';
        detail = `${unit} is already ${probe.ownership.activeState || probe.ownership.loadState} with unit state '${probe.ownership.unitFileState || 'unknown'}'; it is not adopted, stopped or overwritten`;
        blockers.push(`${unit} ownership is ambiguous; choose another service name or resolve it yourself`);
        conflicts.push({ kind: 'service', unit, detail });
      } else if (!this.runsThisInstance(probe.ownership.execStart, role)) {
        status = 'blocked';
        detail = `${unit} already exists and does not run this instance; it is not adopted, stopped or overwritten`;
        blockers.push(`${unit} is already defined for something else; choose another service name or resolve it yourself`);
        conflicts.push({ kind: 'service', unit, detail });
      } else if (
        probe.ownership.activeState === 'active' &&
        probe.ownership.unitFileState === 'enabled'
      ) {
        status = 'complete';
        detail = `${unit} is already enabled and active for this instance`;
        instanceServiceRunning = true;
        if (role === 'core') coreUnitServesThisInstance = true;
      }
      steps.push({
        id,
        label: LABELS[id],
        status,
        privileged: true,
        commands: installCommands,
        detail,
      });
    }

    if (request.backend === 'external' && existing?.backend === 'external') {
      try {
        const foreground = foregroundServiceStatus(this.target);
        coreUnitServesThisInstance = foreground.corePid !== null;
        instanceServiceRunning = foreground.managerPid !== null || foreground.corePid !== null;
      } catch (error) {
        blockers.push(`foreground ownership could not be checked: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    if (runtimeStep?.status === 'pending' && instanceServiceRunning) {
      const stepIndex = steps.findIndex((step) => step.id === 'runtime');
      const detail = `${runtimeStep.detail}; stop this instance's manager and core before setup changes the runtime pointer`;
      const step = steps[stepIndex];
      if (step !== undefined) steps[stepIndex] = { ...step, status: 'blocked', detail };
      blockers.push(detail);
    }

    // Ports matter only when this setup still has to start a core: an already
    // running core of this instance owns both endpoints by definition.
    if (!coreUnitServesThisInstance) {
      for (const [label, port] of [
        ['controller', request.controllerPort],
        ['mixed', request.mixedPort],
      ] as const) {
        const state = this.deps.portState
          ? await this.deps.portState(port)
          : await probePort(port);
        if (state === 'free') continue;
        const detail =
          state === 'occupied'
            ? `${label} port ${String(port)} already has a listener that this setup cannot attribute to itself; choose another port or exit`
            : `${label} port ${String(port)} could not be checked on this host; choose another port or exit`;
        blockers.push(detail);
        conflicts.push({ kind: 'port', label, port, state, detail });
      }
    }

    return {
      target: this.target,
      host,
      user: request.user,
      backend: request.backend,
      services: { manager: request.managerService, core: request.coreService },
      endpoints: {
        controller: `127.0.0.1:${String(request.controllerPort)}`,
        mixedPort: request.mixedPort,
      },
      core: {
        channel: request.channel,
        version: request.release?.tag ?? null,
        installedVersion: coreStatus.version,
      },
      units,
      steps,
      blockers,
      conflicts,
      portPreflightRequired: !coreUnitServesThisInstance,
      privilegedCommands: steps.flatMap((step) => step.commands ?? []),
    };
  }

  /**
   * Execute the pending steps in order.
   *
   * Without `confirmed` nothing at all happens; without `allowAdministration`
   * the user-level steps still run and the first privileged step reports itself
   * declined, leaving the completed work in place (spec: "Decline privileged
   * operation").
   */
  async apply(
    plan: SetupPlan,
    options: { readonly confirmed: boolean; readonly allowAdministration: boolean },
  ): Promise<SetupResult> {
    if (!options.confirmed) {
      throw new CoordinatorError(
        'confirmation_required',
        'setup changes nothing until the reviewed plan is confirmed',
      );
    }
    if (plan.blockers.length > 0) {
      throw new CoordinatorError('blocked', `plan has blockers: ${plan.blockers.join('; ')}`);
    }
    // Privileged commands really execute (and `sudo` may prompt, so the user
    // sees the password request rather than a silently skipped step).
    const run = this.deps.run ?? ((argv) => runCommand(argv, { inherit: true }));
    const steps: CoordinatorStep[] = plan.steps.map((step) => ({ ...step }));
    const setStep = (id: CoordinatorStepId, status: CoordinatorStepStatus, detail: string): void => {
      const step = steps.find((entry) => entry.id === id);
      if (step !== undefined) steps[steps.indexOf(step)] = { ...step, status, detail };
    };

    // An unsupported host stops everything: no download, no instance, no unit.
    if (!plan.host.supported) {
      return {
        complete: false,
        steps,
        unfinished: steps.filter((step) => step.status !== 'complete').map((step) => step.id),
        instanceReady: false,
        coreReady: false,
        servicesRegistered: false,
      };
    }

    if (plan.portPreflightRequired) {
      for (const [label, port] of [
        ['controller', Number(plan.endpoints.controller.slice(plan.endpoints.controller.lastIndexOf(':') + 1))],
        ['mixed', plan.endpoints.mixedPort],
      ] as const) {
        const state = this.deps.portState
          ? await this.deps.portState(port)
          : await probePort(port);
        if (state === 'free') continue;
        const detail = state === 'occupied'
          ? `${label} port ${String(port)} now has a listener in this Linux environment; choose another port or exit`
          : `${label} port ${String(port)} could not be checked immediately before setup; choose another port or exit`;
        setStep('preflight', 'blocked', detail);
        return this.result(steps, plan.backend);
      }
    }

    const instancePending = this.stepStatus(steps, 'instance') === 'pending';
    const runtimePending = this.stepStatus(steps, 'runtime') === 'pending';
    if (instancePending || runtimePending) {
      try {
        this.deps.progress?.('Preparing the managed instance and private runtime config...');
        const applied = this.setupService().apply(this.newInstancePlan(plan));
        if (instancePending) {
          setStep(
            'instance',
            'complete',
            applied.created ? `created ${this.target}` : `reused ${this.target}`,
          );
        }
        if (runtimePending) {
          const detail = applied.preservedRuntimeFile === null
            ? 'private bootstrap config, controller secret and runtime/current link are ready'
            : `preserved the previous runtime file at ${applied.preservedRuntimeFile}; private bootstrap config and runtime/current link are ready`;
          setStep('runtime', 'complete', detail);
        }
      } catch (error) {
        setStep(
          instancePending ? 'instance' : 'runtime',
          'failed',
          error instanceof Error ? error.message : String(error),
        );
        return this.result(steps, plan.backend);
      }
    }

    if (this.stepStatus(steps, 'core') === 'pending') {
      const source = await this.deps.coreSource?.();
      if (source === undefined) {
        setStep('core', 'blocked', 'no verified release source was supplied; nothing was downloaded');
        return this.result(steps, plan.backend);
      }
      let outcome: CoreMaintenanceResult;
      try {
        this.deps.progress?.(`Downloading, verifying and checking Mihomo ${source.release.tag}...`);
        outcome = await this.core(plan.endpoints).install({
          release: source.release,
          channel: plan.core.channel,
          checksums: source.checksums,
          download: source.download,
          ...(source.arch === undefined ? {} : { arch: source.arch }),
          // First run has no core service to restart yet: the unit is registered
          // and started by the coreUnit step, which is where activation is
          // really verified. Claiming a healthy core here would be a guess.
          service: source.service ?? null,
          operationId: this.deps.operationId?.() ?? newOperationId(newOperationEpoch()),
        });
      } catch (error) {
        setStep('core', 'failed', error instanceof Error ? error.message : String(error));
        return this.result(steps, plan.backend);
      }
      if (outcome.outcome === 'installed') {
        setStep(
          'core',
          'complete',
          source.service === undefined
            ? `core ${String(outcome.version)} verified and installed; ${plan.backend === 'external' ? 'the foreground launcher starts it' : 'the core unit starts it'}`
            : `core ${String(outcome.version)} verified, installed and running`,
        );
      } else {
        setStep(
          'core',
          'failed',
          `${outcome.outcome}: ${outcome.failure?.message ?? 'the existing core was kept'}`,
        );
        return this.result(steps, plan.backend);
      }
    }

    for (const [id, serviceName] of [
      ['managerUnit', plan.services.manager],
      ['coreUnit', plan.services.core],
    ] as const) {
      if (this.stepStatus(steps, id) !== 'pending') continue;
      if (!options.allowAdministration) {
        setStep(id, 'declined', 'the privileged action was declined; user-level work is kept');
        break;
      }
      const step = steps.find((entry) => entry.id === id);
      const commands = step?.commands ?? [];
      const unit = plan.units.find((entry) => entry.service === serviceName);
      if (unit === undefined) {
        setStep(id, 'failed', `the plan carries no ${id} unit`);
        return this.result(steps, plan.backend);
      }
      let staged: string;
      try {
        this.deps.progress?.(`Registering and starting ${serviceName}...`);
        staged = this.deps.stage
          ? this.deps.stage(serviceName, unit.text)
          : this.stageUnit(serviceName, unit.text);
      } catch (error) {
        setStep(id, 'failed', `could not stage the ${id} unit file`);
        void error;
        return this.result(steps, plan.backend);
      }
      for (const command of commands) {
        const argv = command.map((token) =>
          typeof token === 'string' && token.startsWith('<staged ') ? staged : token,
        );
        const outcome = await run(argv);
        if (outcome.code !== 0) {
          if (isPrivilegeRefusal(outcome)) {
            setStep(id, 'declined', `${argv[0]} refused: administrator permission is required`);
          } else {
            setStep(id, 'failed', `${String(argv[0])} exited ${String(outcome.code)}`);
          }
          return this.result(steps, plan.backend);
        }
      }
      setStep(id, 'complete', `${serviceName} registered and started`);
    }

    return this.result(steps, plan.backend);
  }

  /** Write the rendered unit to a private file root can read. */
  private stageUnit(serviceName: string, text: string): string {
    const dir = join(this.target, 'staged');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, `${serviceName}.service`);
    writeFileSync(path, text, { mode: 0o600 });
    return path;
  }

  private stepStatus(steps: readonly CoordinatorStep[], id: CoordinatorStepId): CoordinatorStepStatus | null {
    return steps.find((step) => step.id === id)?.status ?? null;
  }

  private result(steps: readonly CoordinatorStep[], backend: InstanceBackend): SetupResult {
    const instanceReady = this.stepStatus(steps, 'instance') === 'complete';
    const coreReady = this.stepStatus(steps, 'core') === 'complete';
    const servicesRegistered =
      backend !== 'external' &&
      this.stepStatus(steps, 'managerUnit') === 'complete' &&
      this.stepStatus(steps, 'coreUnit') === 'complete';
    const unfinished = steps
      .filter((step) => !['complete', 'manual'].includes(step.status) && step.id !== 'preflight')
      .map((step) => step.id);
    return {
      complete: unfinished.length === 0,
      steps,
      unfinished,
      instanceReady,
      coreReady,
      servicesRegistered,
    };
  }
}
