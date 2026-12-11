/**
 * PTY host for the shipped entry path.
 *
 * Seeds a schema-v2 instance, starts the real daemon over its control socket,
 * then execs `dist/cli.js` on this process's stdio so the alternate screen,
 * raw mode and exit status belong to the CLI itself. This is the end-to-end
 * counterpart to the in-process fixtures: no daemon, socket or terminal
 * behaviour is faked between the CLI and the TUI.
 *
 * Usage: node managed-pty-app.mjs <controller-host:port> [--inject-application]
 */

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  emptyStateV2,
  serializeInstance,
  serializeStateV2,
  startDaemon,
} from '../../dist/index.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGE = join(HERE, '..', '..');
const NOW = '2026-12-10T12:00:00.000Z';
const INSTANCE_ID = 'inst_0123456789abcdef01234567';

const controller = process.argv[2];
if (controller === undefined) {
  process.stderr.write('managed-pty-app: a controller host:port is required\n');
  process.exit(2);
}

const root = mkdtempSync(join(tmpdir(), 'clashtui-pty-instance-'));
const runtime = mkdtempSync(join(tmpdir(), 'clashtui-pty-runtime-'));

writeFileSync(
  join(root, 'instance.json'),
  serializeInstance({
    schemaVersion: 2,
    instanceId: INSTANCE_ID,
    user: 'pty-tester',
    backend: 'systemd',
    services: { manager: 'clashtui-manager', core: 'mihomo-core' },
    endpoints: { controller, mixedPort: 7890 },
    createdAt: NOW,
  }),
  { mode: 0o600 },
);
mkdirSync(join(root, 'state'), { recursive: true });
writeFileSync(join(root, 'state', 'current.json'), serializeStateV2(emptyStateV2(NOW)), {
  mode: 0o600,
});

const env = {
  ...process.env,
  CLASHTUI_INSTANCE: root,
  XDG_RUNTIME_DIR: runtime,
  TERM: process.env['TERM'] ?? 'xterm-256color',
};

// An injected application keeps the socket, the CLI and the terminal real while
// isolating the tour from core/service assembly it does not exercise.
const application = {
  async dispatch(method, path) {
    if (path === '/status') {
      return {
        instance: { endpoints: { mixedPort: 7890 }, backend: 'systemd', services: { manager: 'clashtui-manager', core: 'mihomo-core' } },
        daemon: { pendingOperations: 0, runningOperations: 0 },
        stateRevision: 1,
        core: { version: '1.19.0', channel: 'stable' },
        profiles: [],
        mode: 'rule',
      };
    }
    return method === 'GET' ? [] : {};
  },
};

let daemon;
try {
  daemon = await startDaemon({
    instanceRoot: root,
    env,
    now: () => new Date(NOW),
    ...(process.argv.includes('--inject-application') ? { application } : {}),
  });
} catch (error) {
  process.stderr.write(`managed-pty-app: daemon failed: ${String(error?.message ?? error)}\n`);
  process.exit(3);
}

const child = spawn(process.execPath, [join(PACKAGE, 'dist', 'cli.js')], {
  stdio: 'inherit',
  env,
  cwd: PACKAGE,
});

// The tour signals the whole process group, so this wrapper must not die ahead
// of the CLI: forward the signal and report the child's own exit status.
for (const name of ['SIGINT', 'SIGTERM']) {
  process.on(name, () => {
    if (child.exitCode === null && child.signalCode === null) child.kill(name);
  });
}

child.on('exit', (code, signal) => {
  void (async () => {
    try {
      await daemon.stop();
    } catch {
      // Teardown only: the CLI's terminal state is already restored by then.
    }
    // Re-raise so the caller observes the same status the CLI produced: a
    // signal-killed child reports its conventional 128+n exit code.
    if (signal !== null) {
      process.exit(128 + (signal === 'SIGINT' ? 2 : signal === 'SIGTERM' ? 15 : 1));
    }
    process.exit(code ?? 1);
  })();
});
