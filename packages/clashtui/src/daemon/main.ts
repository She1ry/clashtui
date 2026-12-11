#!/usr/bin/env node
/**
 * Daemon executable entry.
 *
 * This module graph must not import Ink/React: the daemon is a headless
 * process. It parses only `--config-dir=` (the full CLI model lands with the
 * CLI tasks) and starts the assembled server.
 */

import { statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { ConfigDirError, resolveConfigDir } from '../config/paths.js';
import { unsupportedRuntime } from '../runtime-guard.js';
import { startDaemon } from './assembly.js';

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function flagValue(argv: readonly string[], name: string): string | undefined {
  const flag = `--${name}=`;
  const hit = argv.find((argument) => argument.startsWith(flag));
  if (hit === undefined) return undefined;
  const value = hit.slice(flag.length);
  if (value === '') {
    throw new ConfigDirError(`${flag}<DIR> requires a value`);
  }
  return value;
}

/**
 * The instance root this daemon manages.
 *
 * `--instance=` is what setup writes into the manager unit's ExecStart, and
 * `CLASHTUI_INSTANCE` is what the CLI honors; `--config-dir=` stays accepted
 * because an operator may already run the daemon that way. Only when none is
 * given does the platform default apply, and it is reported as the resolved root
 * rather than assumed.
 */
function resolveRoot(argv: readonly string[]): string {
  // An argument the daemon does not know would otherwise be ignored, and the
  // process would quietly manage a different instance than the caller intended.
  for (const argument of argv) {
    if (argument.startsWith('--') && !/^(--(instance|config-dir)=|help$|version$)/.test(argument)) {
      throw new ConfigDirError(`unknown argument ${JSON.stringify(argument)}; use --instance=<DIR>`);
    }
  }
  const explicit =
    flagValue(argv, 'instance') ??
    flagValue(argv, 'config-dir') ??
    process.env['CLASHTUI_INSTANCE'];
  if (explicit !== undefined && explicit !== '') return explicit;
  return resolveConfigDir({
    platform: process.platform,
    env: process.env,
    executableDir: dirname(resolve(process.argv[1] ?? '.')),
    isDirectory,
  });
}

async function main(): Promise<void> {
  const tooOld = unsupportedRuntime();
  if (tooOld !== null) {
    process.stderr.write(tooOld);
    process.exitCode = 2;
    return;
  }
  let root: string;
  try {
    root = resolveRoot(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(
      `clashtui daemon: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 2;
    return;
  }
  try {
    const daemon = await startDaemon({ instanceRoot: root });
    process.stderr.write(
      `clashtui daemon ${daemon.operationEpoch} listening on ${daemon.socketPath}\n`,
    );
    if (daemon.gate.blocked) {
      process.stderr.write(
        `clashtui daemon: recovery required (${daemon.gate.blockReason ?? 'unknown reason'}); business writes are blocked\n`,
      );
    }
    let stopping = false;
    const shutdown = (signal: string): void => {
      if (stopping) return;
      stopping = true;
      process.stderr.write(`clashtui daemon: ${signal} received, stopping\n`);
      void daemon.stop().then(
        () => {
          process.exit(0);
        },
        (error: unknown) => {
          process.stderr.write(
            `clashtui daemon: shutdown failed: ${error instanceof Error ? error.message : String(error)}\n`,
          );
          process.exit(1);
        },
      );
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  } catch (error) {
    process.stderr.write(
      `clashtui daemon: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}

void main();
