/**
 * Production TUI entry (task 5.1).
 *
 * Opens the instance's IPC socket and renders `ProductionApp`. It reads only
 * the instance record and the runtime token; every business read/write goes
 * through the daemon.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as React from 'react';
import { render } from 'ink';

import { IpcClient } from '../../ipc/client.js';
import {
  controlSocketPath,
  controlTokenPath,
  instancePaths,
  readInstance,
  resolveRuntimeDir,
} from '../../config/instance.js';
import { resolveTokens } from '../design/tokens.js';
import { loadOptionalTheme } from '../theme.js';
import { TerminalLifecycle } from '../terminal.js';
import { ProductionApp } from './app.js';

export interface AppTuiOptions {
  readonly instanceRoot: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export async function runAppTui(options: AppTuiOptions): Promise<number> {
  const paths = instancePaths(options.instanceRoot);
  const instance = readInstance(paths.instanceFile);
  if (instance === undefined) return 2;
  const runtime = resolveRuntimeDir({
    root: options.instanceRoot,
    instanceId: instance.instanceId,
    env: options.env,
  });
  const token = readFileSync(controlTokenPath(runtime.dir), 'utf8').trim();
  const client = new IpcClient({
    socketPath: controlSocketPath(runtime.dir),
    token,
  });
  // Protocol and capability negotiation happens before the first frame, so a
  // mismatched daemon is rejected rather than half-rendered.
  let capabilities: readonly string[];
  try {
    capabilities = (await client.handshake()).capabilities;
  } catch (error) {
    process.stderr.write(`clashtui: daemon handshake failed: ${
      error instanceof Error ? error.message : String(error)
    }\n`);
    return 1;
  }
  const themePath = join(options.instanceRoot, 'theme.yaml');
  const theme = existsSync(themePath)
    ? loadOptionalTheme(themePath, 'mihomo')
    : undefined;
  const tokens = resolveTokens({
    ...(theme === undefined ? {} : { theme }),
    env: options.env,
    isTty: process.stdout.isTTY === true,
    // The approved daily frames paint a cyan brand; the default palette keeps
    // magenta for the frozen English baselines.
    preset: 'daily',
  });
  // The terminal lifecycle owns the alternate screen, raw-mode cleanup and
  // SIGINT/SIGTERM restoration (same adapter as the legacy TUI).
  const lifecycle = new TerminalLifecycle();
  lifecycle.enter();
  lifecycle.installSignals();
  let app;
  try {
    app = render(
      React.createElement(ProductionApp, { client, tokens, capabilities }),
      { exitOnCtrlC: false },
    );
  } catch (error) {
    lifecycle.restore();
    lifecycle.dispose();
    throw error;
  }
  lifecycle.attach(app as unknown as { cleanup(): void });
  await app.waitUntilExit();
  lifecycle.restore();
  lifecycle.dispose();
  return 0;
}
