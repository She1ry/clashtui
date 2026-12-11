/**
 * CLI bootstrap.
 *
 * Argument parsing, rendering and command dispatch live under `src/cli/`; the
 * process entry point only forwards the argv slice and the resulting exit code.
 */

import { run } from './cli/run.js';

/**
 * Run the CLI.
 *
 * @param argv Arguments *after* the executable and script path
 *   (`process.argv.slice(2)`).
 * @returns The process exit code.
 */
export async function main(argv: readonly string[]): Promise<number> {
  return run(argv);
}
