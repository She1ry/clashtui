/**
 * Run the CLI and return its exit code.
 *
 * This is the only entry path the release ships: help, version and shell
 * completion exit locally, and everything else reaches a managed instance —
 * `tui` opens its daemon-backed shell, every other command is an IPC request in
 * `v2.ts`. Nothing here resolves a config root, initialises one or parses
 * `config.yaml`; the retired direct-write commands are refused by name.
 */

import { existsSync } from 'node:fs';

import { EXIT_FAILURE, EXIT_SUCCESS, EXIT_USAGE } from '../exit.js';
import { controlTokenPath, instancePaths, resolveRuntimeDir } from '../config/instance.js';
import { FULL_VERSION, PKG_NAME, PKG_VERSION } from '../version.js';
import { runAppTui } from '../tui/app/run.js';
import { defaultTargetInstance, isManagedInstance, runWizard } from '../setup/wizard.js';
import { createProductionCoreSource } from '../setup/production.js';
import { runV2 } from './v2.js';
import { retiredCommand } from './retired.js';
import { renderHelp } from './help.js';
import {
  detectCompletionShell,
  generateCompletion,
  isCompletionShell,
} from './completion/index.js';
import { UsageError, parse, topLevel } from './parse.js';
import { readInstance } from '../config/instance.js';
import type { InstanceRecord } from '../config/instance.js';
import { ensureForegroundService } from '../service/foreground.js';

/** Never throws: a corrupt instance file is reported by the app itself. */
function readInstanceSafe(root: string): InstanceRecord | null {
  try {
    return readInstance(instancePaths(root).instanceFile) ?? null;
  } catch {
    return null;
  }
}
import type { Invocation } from './parse.js';

/** Output sink; injectable so tests can capture rendering without spawning. */
export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

/** Startup dependencies that tests can override. */
export interface StartupEnvironment {
  readonly platform?: NodeJS.Platform;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /**
   * Test seam for `daemon start|stop`.
   *
   * A manager cannot start itself over its own control socket, so these two
   * verbs are local service actions instead of IPC requests. Production leaves
   * this undefined and the CLI drives the instance service backend.
   */
  readonly managerControl?: (input: {
    readonly instance: Pick<InstanceRecord, 'backend' | 'services'>;
    readonly operation: 'start' | 'stop';
  }) => Promise<void>;
  /**
   * Test seam for the ownership check in front of `daemon start|stop`.
   *
   * Production reads the backend's MainPID. A unit that is inactive reports 0,
   * which is exactly the case where stopping it would leave a manually started
   * manager serving.
   */
  readonly managerMainPid?: (input: {
    readonly instance: Pick<InstanceRecord, 'backend' | 'services'>;
  }) => Promise<number | null>;
  /** Test seams for the interactive start path; production uses the detached launcher and real TUI. */
  readonly ensureExternalService?: (input: {
    readonly instanceRoot: string;
    readonly cliEntry: string;
    readonly env: Readonly<Record<string, string | undefined>>;
  }) => Promise<unknown>;
  readonly openTui?: (
    instanceRoot: string,
    env: Readonly<Record<string, string | undefined>>,
  ) => Promise<number>;
  readonly interactive?: boolean;
}

const defaultIo: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

/** `--version` prints the full build version, `-V` the package version. */
export function versionLine(longForm: boolean): string {
  return `${PKG_NAME} ${longForm ? FULL_VERSION : PKG_VERSION}\n`;
}

/**
 * Commands that kept their name but changed owner: they are managed requests
 * now, so an instance must be selected and no config root is resolved.
 */
const MANAGED_BY_ORIGINAL_NAME = new Set([
  'mode.query',
  'mode.rule',
  'mode.direct',
  'mode.global',
  'profile.list',
]);

/** The instance the caller selected, through `--instance` or the environment. */
function selectedInstance(
  invocation: Invocation,
  environment: StartupEnvironment,
): string | null {
  const top = topLevel(invocation);
  const value = top.values.get('instance');
  if (typeof value === 'string' && value !== '') return value;
  const fromEnv = (environment.env ?? process.env)['CLASHTUI_INSTANCE'];
  return typeof fromEnv === 'string' && fromEnv !== '' ? fromEnv : null;
}

/**
 * Open a managed instance's TUI, or say precisely why it cannot open.
 *
 * The app reads the control token before it renders, so an instance whose
 * manager is not running would otherwise surface a raw ENOENT stack trace from
 * the default entry path.
 */
async function openManagedTui(
  instanceRoot: string,
  env: Readonly<Record<string, string | undefined>>,
  io: CliIo,
  environment: StartupEnvironment,
): Promise<number> {
  const instance = readInstanceSafe(instanceRoot);
  if (instance !== null) {
    if (instance.backend === 'external' && (environment.interactive ?? process.stdin.isTTY === true)) {
      try {
        const input = {
          instanceRoot,
          cliEntry: process.argv[1] ?? 'clashtui',
          env,
        };
        if (environment.ensureExternalService !== undefined) {
          await environment.ensureExternalService(input);
        } else {
          await ensureForegroundService(instanceRoot, {
            cliEntry: input.cliEntry,
            env: env as NodeJS.ProcessEnv,
          });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        io.stderr(`Error: could not start ClashTui services for ${instanceRoot}: ${message}\n`);
        return EXIT_FAILURE;
      }
      return environment.openTui === undefined
        ? runAppTui({ instanceRoot, env })
        : environment.openTui(instanceRoot, env);
    }
    const runtime = resolveRuntimeDir({ root: instanceRoot, instanceId: instance.instanceId, env });
    if (!existsSync(controlTokenPath(runtime.dir))) {
      const startCommand = instance.backend === 'external'
        ? `clashtui --instance=${instanceRoot} service run`
        : `clashtui --instance=${instanceRoot} daemon start`;
      io.stderr(
        `Error: the manager for ${instanceRoot} is not running (no control token under ${runtime.dir}).\n` +
          `Start it with: ${startCommand}\n`,
      );
      return EXIT_FAILURE;
    }
  }
  return environment.openTui === undefined
    ? runAppTui({ instanceRoot, env })
    : environment.openTui(instanceRoot, env);
}

/** Run the CLI. */
export async function run(
  argv: readonly string[],
  io: CliIo = defaultIo,
  environment: StartupEnvironment = {},
): Promise<number> {
  let outcome;
  try {
    outcome = parse(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      const retired = retiredCommand(argv);
      io.stderr(retired ?? error.rendered);
      return EXIT_USAGE;
    }
    throw error;
  }

  if (outcome.kind === 'help') {
    io.stdout(renderHelp(outcome.command, outcome.longForm));
    return EXIT_SUCCESS;
  }
  if (outcome.kind === 'version') {
    io.stdout(versionLine(outcome.longForm));
    return EXIT_SUCCESS;
  }

  const top = topLevel(outcome.invocation);
  if (top.values.has('generate-shell-completion')) {
    // Rust handles this before any instance resolution (`handle_early_exit`).
    const requested = top.values.get('generate-shell-completion');
    if (typeof requested === 'string') {
      if (!isCompletionShell(requested)) {
        io.stderr(`Error: invalid shell '${requested}'\n`);
        return EXIT_FAILURE;
      }
      io.stderr(`Target Shell is ${requested}\n`);
      io.stdout(generateCompletion(requested));
    } else {
      const detected = detectCompletionShell(
        environment.env ?? process.env,
        environment.platform ?? process.platform,
      );
      if (detected === undefined) {
        io.stderr('Unable to determine which shell you are running\n');
        io.stderr(
          `Try use --generate-shell-completion=<your shell> to specify\n`,
        );
        io.stderr(`run '${PKG_NAME} --help' to get possible values\n`);
        io.stderr('generate completion success');
        return EXIT_SUCCESS;
      }
      io.stderr(`Detected Shell is ${detected}\n`);
      io.stdout(generateCompletion(detected));
    }
    io.stderr('generate completion success');
    return EXIT_SUCCESS;
  }

  const action = outcome.invocation.command.action;
  if (action === 'tui') {
    const env = environment.env ?? process.env;
    const selected = selectedInstance(outcome.invocation, environment);
    if (selected !== null) {
      // An explicit choice is honoured, but never invented: a directory without
      // instance.json is reported instead of being initialised or replaced by
      // the default instance.
      if (!isManagedInstance(selected)) {
        io.stderr(`Error: ${selected} is not a managed instance; run setup first.\n`);
        return EXIT_USAGE;
      }
      return openManagedTui(selected, env, io, environment);
    }
    const fallback = defaultTargetInstance(env);
    if (fallback !== null && isManagedInstance(fallback)) {
      return openManagedTui(fallback, env, io, environment);
    }
    // First run on this machine: guided setup, which changes nothing until the
    // reviewed plan is confirmed. The release source is wired here on purpose:
    // without it a fresh machine has no core to install and setup stops before
    // it creates anything.
    return runWizard({
      io,
      env,
      cliPath: process.argv[1] ?? 'clashtui',
      interactive: process.stdin.isTTY === true,
      coreSource: createProductionCoreSource('stable', { env }),
      onReady: async (instanceRoot) => openManagedTui(instanceRoot, env, io, environment),
    });
  }
  if (action.startsWith('v2.') || MANAGED_BY_ORIGINAL_NAME.has(action)) {
    return runV2(outcome.invocation, io, environment);
  }

  const retired = retiredCommand(argv);
  io.stderr(retired ?? `Error: '${outcome.invocation.command.binPath}' is not a managed command.\n`);
  return EXIT_FAILURE;
}
