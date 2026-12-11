#!/usr/bin/env node
/**
 * Compiled CLI entry point.
 *
 * This file only bootstraps the process: argument parsing and the command
 * skeleton are added by migration task 1.3, and the TUI front end by task 5.1.
 * Everything it needs is imported from `dist/`, so it stays a two-line file.
 */

import { unsupportedRuntime } from './runtime-guard.js';

// The check has to run before the real graph is parsed, so `main.js` arrives by
// dynamic import: a static import would link the whole tree first and the user
// would read a SyntaxError from inside node_modules instead of this message.
const tooOld = unsupportedRuntime();
if (tooOld !== null) {
  process.stderr.write(tooOld);
  process.exit(2);
}

const { main } = await import('./main.js');

process.exitCode = await main(process.argv.slice(2));
