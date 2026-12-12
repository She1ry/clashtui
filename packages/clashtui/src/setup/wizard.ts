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
  /** Executable path used in copyable post-setup commands. */
  readonly cliPath?: string;
  /** Called after a confirmed setup is complete so the normal interactive CLI can open immediately. */
  readonly onReady?: (instanceRoot: string) => Promise<number>;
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

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:=+-]+$/.test(value)) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function cliCommand(cliPath: string, instance: string, openTui: boolean): string {
  const args = [`--instance=${instance}`];
  if (!openTui) args.push('service', 'run');
  return [cliPath, ...args].map(shellQuote).join(' ');
}

function wrapDetail(value: string, width: number): string[] {
  const words = value.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (line !== '' && line.length + word.length + 1 > width) {
      lines.push(line);
      line = word;
    } else {
      line = line === '' ? word : `${line} ${word}`;
    }
  }
  if (line !== '') lines.push(line);
  return lines;
}

function printSteps(io: CliIo, steps: readonly { readonly status: string; readonly label: string; readonly detail: string }[]): void {
  for (const step of steps) {
    const heading = `  [${step.status.padEnd(8)}] ${step.label}`;
    io.stdout(`${heading}\n`);
    const indent = ' '.repeat(heading.length);
    for (const line of wrapDetail(step.detail, 88 - indent.length)) {
      io.stdout(`${indent}${line}\n`);
    }
  }
}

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
  io.stdout(`\nChecking Mihomo ${defaults.channel} release metadata and published checksums...\n`);
  try {
    coreInstall = await deps.coreSource?.();
  } catch (error) {
    coreFailure = error instanceof Error ? error.message : String(error);
  }
  if (coreInstall !== undefined) {
    io.stdout(`Resolved Mihomo release: ${coreInstall.release.tag}\n`);
  }
  if (coreInstall === undefined && !isManagedInstance(target)) {
    io.stdout('\nCould not resolve a Mihomo release, and this target has no installed core.\n');
    if (coreFailure !== null) io.stdout(`  reason: ${coreFailure}\n`);
    io.stdout('For GitHub timeouts, set CLASHTUI_GITHUB_MIRROR_BASE to a trusted HTTPS mirror that supports release metadata and assets, then retry.\n');
    io.stdout('Nothing was created, downloaded or registered. Check the source and run setup again.\n');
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
    progress: (message) => io.stdout(`  ${message}\n`),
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

  io.stdout('\nPlanned changes (review before confirming)\n');
  io.stdout(`  instance   ${plan.target}\n`);
  io.stdout(`  run user   ${plan.user}\n`);
  io.stdout(`  core       ${plan.core.version ?? 'not installed; a verified release must be selected'} (${plan.core.channel})\n`);
  io.stdout(plan.backend === 'external'
    ? '  services   foreground launcher (manager and Mihomo supervised together)\n'
    : `  services   ${plan.services.manager}, ${plan.services.core} (independent)\n`);
  if (plan.backend === 'external') {
    const cliPath = deps.cliPath ?? 'clashtui';
    io.stdout(`  startup    ${cliCommand(cliPath, plan.target, false)}\n`);
  }
  io.stdout(`  endpoints  ${plan.endpoints.controller} loopback, mixed ${String(plan.endpoints.mixedPort)}\n`);
  printSteps(io, plan.steps);
  if (plan.privilegedCommands.length > 0) {
    io.stdout('\nCommands that need administrator permission:\n');
    for (const argv of plan.privilegedCommands) {
      io.stdout(`  ${argv.join(' ')}\n`);
    }
  }
  io.stdout('\nTUN stays off; system proxy and shell settings are unchanged. Existing services and files are left alone except for changes listed in this plan.\n');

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

  io.stdout('\nApplying the confirmed setup plan...\n');
  const result = await coordinator.apply(plan, {
    confirmed: true,
    allowAdministration: true,
  });

  io.stdout('\nResult\n');
  printSteps(io, result.steps);

  if (!result.complete) {
    io.stdout(`\nSetup stopped at: ${result.unfinished.join(', ')}.\n`);
    io.stdout('Completed user-level work is kept. Run setup again to continue from here.\n');
    close?.();
    return 1;
  }

  io.stdout(`\nManaged instance ready: ${plan.target}\n`);
  if (plan.backend === 'external') {
    const cliPath = deps.cliPath ?? 'clashtui';
    const launcher = cliCommand(cliPath, plan.target, false);
    const tui = cliCommand(cliPath, plan.target, true);
    io.stdout('\nThe manager and Mihomo start automatically for this session when the interface opens.\n');
    io.stdout(`For reboot startup, add this command to the environment's startup entry:\n  ${launcher}\n`);
    io.stdout('Setup did not edit shell profiles or the environment startup entry. The detached service log is kept private inside the instance.\n');
    io.stdout(`Next: open the interface with ${tui}, then add a subscription on the Profiles page.\n`);
    io.stdout('No subscription is configured yet; the interface starts with an empty profile list.\n');
    close?.();
    if (deps.onReady !== undefined) {
      io.stdout('\nStarting services and opening ClashTui...\n');
      return deps.onReady(plan.target);
    }
    return 0;
  }
  io.stdout('No subscription is configured yet; the interface starts with an empty profile list.\n');
  io.stdout('Next: run `clashtui` to open the interface, then add a subscription on the Profiles page.\n');
  close?.();
  return deps.onReady === undefined ? 0 : deps.onReady(plan.target);
}
