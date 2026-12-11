/**
 * First-run setup wizard.
 *
 * Collects the few choices a fresh machine needs, shows one reviewable plan, and
 * hands execution to `SetupCoordinator`. Nothing here touches the host before
 * the confirmation: preflight is read-only, the plan is printed first, and every
 * privileged command appears in that printout.
 *
 * Kept separate from `cli/run.ts` so the flow is testable with scripted answers
 * and fake service operations, without a PTY or a real systemd.
 */

import { existsSync } from 'node:fs';

import { instancePaths } from '../config/instance.js';
import type { InstanceBackend } from '../config/instance.js';
import type { CliIo } from '../cli/run.js';
import { SetupCoordinator } from './coordinator.js';
import type { CoreInstallSource, CoordinatorDeps, SetupConflict } from './coordinator.js';
import type { CoreChannel } from '../core/release.js';
import { defaultInstancesDir, detectHost, legacyArtifactsIn } from './preflight.js';
import type { HostReport } from './preflight.js';

export interface WizardDefaults {
  readonly managerService: string;
  readonly coreService: string;
  readonly controllerPort: number;
  readonly mixedPort: number;
  readonly channel: CoreChannel;
}

export const WIZARD_DEFAULTS: WizardDefaults = {
  managerService: 'clashtui-manager',
  coreService: 'mihomo-core',
  controllerPort: 19090,
  mixedPort: 7890,
  channel: 'stable',
};

export interface WizardDeps {
  readonly io: CliIo;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** False when stdin is piped; the wizard then reports instead of prompting. */
  readonly interactive?: boolean;
  /** Scriptable in tests; defaults to a real readline on the terminal. */
  readonly ask?: (question: string) => Promise<string>;
  readonly host?: HostReport;
  readonly defaults?: WizardDefaults;
  readonly coordinatorDeps?: CoordinatorDeps;
  readonly coreSource?: () => Promise<CoreInstallSource | undefined>;
  /** Where a fresh instance goes when the user accepts the default. */
  readonly defaultTarget?: string;
}

/** The canonical instance a completed setup selects (spec: guided-installation). */
export function defaultTargetInstance(
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  const base = defaultInstancesDir(env);
  return base === '' ? null : `${base}/default`;
}

/** True only when the directory already holds a valid managed instance. */
export function isManagedInstance(root: string): boolean {
  try {
    return existsSync(instancePaths(root).instanceFile);
  } catch {
    return false;
  }
}

function positivePort(value: string, fallback: number): number | null {
  if (value === '') return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : null;
}

/** How often the user may pick different ports before setup gives up. */
const MAX_PORT_RETRIES = 3;

function hasPortConflict(plan: { readonly conflicts: readonly SetupConflict[] }): boolean {
  return plan.conflicts.some((conflict) => conflict.kind === 'port');
}

/**
 * Run the wizard. Returns the process exit code: 0 only when every step the
 * user agreed to is verified complete.
 */
export async function runWizard(deps: WizardDeps): Promise<number> {
  const env = deps.env ?? (process.env as Record<string, string | undefined>);
  const io = deps.io;
  const defaults = deps.defaults ?? WIZARD_DEFAULTS;
  // A piped stdin has no answers to wait for: report the state and stop rather
  // than hanging a script or a CI job on a prompt.
  if (deps.ask === undefined && deps.interactive === false) {
    io.stdout('clashtui first-run setup needs a terminal to review its plan.\n');
    io.stdout('Run `clashtui` interactively to set up an instance; the plan is shown before anything changes (docs/INSTALL-LINUX.md).\n');
    return 2;
  }

  // The default asker owns its readline and closes it when the flow ends.
  let close: (() => void) | null = null;
  let ask = deps.ask;
  if (ask === undefined) {
    const { createInterface } = await import('node:readline/promises');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    close = () => rl.close();
    ask = (question: string) => rl.question(question);
  }

  io.stdout('clashtui first-run setup\n\n');

  const host = deps.host ?? (await detectHost({ ...(deps.coordinatorDeps?.preflight ?? {}), env }));
  io.stdout(`  host      ${host.os.prettyName || host.os.id || 'unknown'} (${host.arch})\n`);
  io.stdout(`  systemd   ${host.systemd ? 'detected' : 'not detected'}\n`);
  io.stdout(`  OpenRC    ${host.openrc ? 'detected' : 'not detected'}\n`);
  io.stdout(`  Node.js   ${host.nodeVersion}${host.npmVersion === null ? ' (npm unavailable)' : ` / npm ${host.npmVersion}`}\n`);
  if (host.existingInstances.length > 0) {
    io.stdout(`  existing managed instances: ${host.existingInstances.join(', ')}\n`);
  }
  const legacy = host.legacyFiles ?? [];
  if (legacy.length > 0) {
    io.stdout(`  files from the retired runtime: ${legacy.join(', ')}\n`);
    io.stdout('  They are not read, imported, changed or deleted. Setup creates a separate managed instance.\n');
  }
  if (!host.supported) {
    io.stdout('\nThis host is outside the automated setup target.\n');
    for (const line of host.missing) {
      io.stdout(`  missing: ${line}\n`);
    }
    io.stdout('Nothing was downloaded, created or registered.\n');
    io.stdout('Install Node.js 22+ and npm on Linux with amd64 or arm64, then run setup again (docs/INSTALL-LINUX.md).\n');
    close?.();
    return 2;
  }

  const targetDefault = deps.defaultTarget ?? defaultTargetInstance(env);
  if (targetDefault === null) {
    io.stdout('Cannot determine a data directory: set XDG_DATA_HOME or HOME.\n');
    close?.();
    return 2;
  }
  const target = (await ask(`\nInstance directory [${targetDefault}]: `)).trim() || targetDefault;
  // An instance directory must not share a home with old data: the managed tree is
  // built from scratch, and a mixed directory would make "what was imported" unknowable.
  const inTarget = legacyArtifactsIn(target);
  if (inTarget.length > 0) {
    io.stdout(`\n${inTarget.join('\n')}\nare inside the chosen instance directory and belong to the retired runtime.\n`);
    io.stdout('This release cannot use that directory: nothing is imported, and old files are never rewritten.\n');
    io.stdout('Choose another instance directory, or move the old files elsewhere yourself. Nothing was created or registered.\n');
    close?.();
    return 2;
  }

  const userDefault = env['USER'] ?? env['LOGNAME'] ?? '';
  const user = (await ask(`Run services as user [${userDefault || 'unknown'}]: `)).trim() || userDefault;
  if (user === '') {
    io.stdout('A run user is required so the units are pinned to it. Nothing was changed.\n');
    close?.();
    return 2;
  }
  if (host.serviceManager === 'external' && user !== userDefault) {
    io.stdout(`The foreground launcher runs as the current user (${userDefault || 'unknown'}); choose that user or nothing will be changed.\n`);
    close?.();
    return 2;
  }

  const backend: InstanceBackend = host.serviceManager;
  const managerService =
    (await ask(`Manager service name [${defaults.managerService}]: `)).trim() || defaults.managerService;
  const coreService =
    (await ask(`Mihomo service name [${defaults.coreService}]: `)).trim() || defaults.coreService;
  if (managerService === coreService) {
    io.stdout('The two services must have different names; nothing was changed.\n');
    close?.();
    return 2;
  }

  const controllerPort = positivePort(
    (await ask(`Loopback controller port [${String(defaults.controllerPort)}]: `)).trim(),
    defaults.controllerPort,
  );
  const mixedPort = positivePort(
    (await ask(`Mixed proxy port [${String(defaults.mixedPort)}]: `)).trim(),
    defaults.mixedPort,
  );
  if (controllerPort === null || mixedPort === null) {
    io.stdout('Ports must be 1-65535; nothing was changed.\n');
    close?.();
    return 2;
  }

  let coreInstall: CoreInstallSource | undefined;
  let coreFailure: string | null = null;
  try {
    coreInstall = await deps.coreSource?.();
  } catch (error) {
    coreFailure = error instanceof Error ? error.message : String(error);
  }
  if (coreInstall === undefined && !isManagedInstance(target)) {
    io.stdout('\nNo core release could be resolved, and this target has no installed core.\n');
    if (coreFailure !== null) io.stdout(`  reason: ${coreFailure}\n`);
    io.stdout('Nothing was created, downloaded or registered. Check the network and run setup again.\n');
    close?.();
    return 2;
  }

  const coordinator = new SetupCoordinator(target, {
    env,
    host,
    ...(coreInstall === undefined
      ? {}
      : { coreSource: async (): Promise<CoreInstallSource> => coreInstall }),
    ...deps.coordinatorDeps,
  });

  const planSetup = async (ports: { readonly controller: number; readonly mixed: number }) => {
    return coordinator.plan({
      user,
      backend,
      managerService,
      coreService,
      controllerPort: ports.controller,
      mixedPort: ports.mixed,
      channel: defaults.channel,
      ...(coreInstall === undefined ? {} : { release: coreInstall.release }),
    });
  };

  let plan;
  try {
    plan = await planSetup({ controller: controllerPort, mixed: mixedPort });
  } catch (error) {
    io.stdout(`Cannot plan this setup: ${error instanceof Error ? error.message : String(error)}\n`);
    io.stdout('Nothing was created or registered.\n');
    close?.();
    return 2;
  }

  // A port someone else already listens on is the one conflict the user can
  // resolve here: list it, offer another port, or exit without touching it.
  for (let attempt = 0; attempt < MAX_PORT_RETRIES && hasPortConflict(plan); attempt += 1) {
    io.stdout('\nThis host already uses a port this setup needs:\n');
    for (const conflict of plan.conflicts) {
      if (conflict.kind === 'port') io.stdout(`  - ${conflict.detail}\n`);
    }
    io.stdout('Choose other ports, or answer nothing to exit; nothing has been changed.\n');
    const nextController = positivePort(
      (await ask(`Loopback controller port [${String(controllerPort)}]: `)).trim(),
      controllerPort,
    );
    const nextMixed = positivePort(
      (await ask(`Mixed proxy port [${String(mixedPort)}]: `)).trim(),
      mixedPort,
    );
    if (nextController === null || nextMixed === null) {
      io.stdout('Ports must be 1-65535; nothing was changed.\n');
      close?.();
      return 2;
    }
    if (nextController === controllerPort && nextMixed === mixedPort) {
      io.stdout('The same ports were kept; nothing was changed.\n');
      close?.();
      return 2;
    }
    try {
      plan = await planSetup({ controller: nextController, mixed: nextMixed });
    } catch (error) {
      io.stdout(`Cannot plan this setup: ${error instanceof Error ? error.message : String(error)}\n`);
      io.stdout('Nothing was created or registered.\n');
      close?.();
      return 2;
    }
  }

  io.stdout('\nPlanned changes\n');
  io.stdout(`  instance   ${plan.target}\n`);
  io.stdout(`  run user   ${plan.user}\n`);
  io.stdout(`  core       ${plan.core.version ?? 'not installed; a verified release must be selected'} (${plan.core.channel})\n`);
  io.stdout(plan.backend === 'external'
    ? '  services   foreground launcher (manager and Mihomo supervised together)\n'
    : `  services   ${plan.services.manager}, ${plan.services.core} (independent)\n`);
  if (plan.backend === 'external') {
    io.stdout(`  startup    clashtui service run --instance=${plan.target}\n`);
  }
  io.stdout(`  endpoints  ${plan.endpoints.controller} loopback, mixed ${String(plan.endpoints.mixedPort)}\n`);
  for (const step of plan.steps) {
    io.stdout(`  [${step.status.padEnd(8)}] ${step.label}: ${step.detail}\n`);
  }
  if (plan.privilegedCommands.length > 0) {
    io.stdout('\nCommands that need administrator permission:\n');
    for (const argv of plan.privilegedCommands) {
      io.stdout(`  ${argv.join(' ')}\n`);
    }
  }
  io.stdout('\nTUN stays off, system proxy and shell environment are not changed, and no existing service or file is stopped, adopted or deleted.\n');

  if (plan.blockers.length > 0) {
    io.stdout('\nThis setup cannot continue:\n');
    for (const blocker of plan.blockers) io.stdout(`  - ${blocker}\n`);
    close?.();
    return 2;
  }

  const answer = (await ask('\nProceed with these changes? [y/N] ')).trim().toLowerCase();
  if (answer !== 'y' && answer !== 'yes') {
    io.stdout('Declined. Nothing was created, downloaded or registered.\n');
    close?.();
    return 2;
  }

  const result = await coordinator.apply(plan, {
    confirmed: true,
    allowAdministration: true,
  });

  io.stdout('\nResult\n');
  for (const step of result.steps) {
    io.stdout(`  [${step.status.padEnd(8)}] ${step.label}: ${step.detail}\n`);
  }

  if (!result.complete) {
    io.stdout(`\nSetup stopped at: ${result.unfinished.join(', ')}.\n`);
    io.stdout('Completed user-level work is kept. Run setup again to continue from here.\n');
    close?.();
    return 1;
  }

  io.stdout(`\nManaged instance ready: ${plan.target}\n`);
  if (plan.backend === 'external') {
    io.stdout(`Add this command to the environment's existing startup entry:\n  clashtui service run --instance=${plan.target}\n`);
    io.stdout('Setup did not edit that entry. Send SIGTERM to the foreground launcher to stop its manager and core.\n');
  }
  io.stdout('No subscription is configured yet; the interface starts with an empty profile list.\n');
  io.stdout('Next: run `clashtui` to open it, then add a subscription on the Profiles page.\n');
  close?.();
  return 0;
}
