#!/usr/bin/env node
/**
 * Reproducible idle/stress resource report for the v2 manager, TUI fixture and
 * a script child. Linux /proc only; no live instance, controller or service.
 *
 * Usage:
 *   node scripts/resource-report.mjs [--idle-seconds 300] [--warmup-seconds 10]
 *                                    [--json] [--keep]
 */

import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  IpcClient,
  OperationStore,
  serializeInstance,
  serializeStateV2,
} from '../dist/index.js';

const root = dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
const argv = process.argv.slice(2);
const json = argv.includes('--json');
const keep = argv.includes('--keep');
function option(name, fallback) {
  const index = argv.indexOf(name);
  if (index === -1) return fallback;
  const value = Number(argv[index + 1]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}
const idleSeconds = option('--idle-seconds', 300);
const warmupSeconds = option('--warmup-seconds', 10);
const sampleMs = 5_000;
const clockTicks = 100;
const now = '2026-11-29T12:00:00.000Z';

function childPids(pid) {
  try {
    return readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map(Number);
  } catch {
    return [];
  }
}

function readProc(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const close = stat.lastIndexOf(')');
    const fields = stat.slice(close + 2).trim().split(/\s+/);
    const utime = Number(fields[11]);
    const stime = Number(fields[12]);
    const rssPages = Number(fields[21]);
    return {
      cpuTicks: utime + stime,
      rssBytes: rssPages * 4096,
    };
  } catch {
    return null;
  }
}

async function sample(pid, milliseconds, label) {
  const start = readProc(pid);
  const started = Date.now();
  let peak = start?.rssBytes ?? 0;
  while (Date.now() - started < milliseconds) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(1000, sampleMs)));
    const current = readProc(pid);
    if (current !== null) peak = Math.max(peak, current.rssBytes);
  }
  const end = readProc(pid);
  const seconds = (Date.now() - started) / 1000;
  const cpu =
    start === null || end === null
      ? null
      : ((end.cpuTicks - start.cpuTicks) / clockTicks / seconds) * 100;
  return {
    label,
    seconds: Math.round(seconds),
    peakRssBytes: peak,
    peakRssMiB: Number((peak / 1024 / 1024).toFixed(1)),
    averageCpuPercent: cpu === null ? null : Number(cpu.toFixed(2)),
  };
}

function prepareInstance(instanceRoot) {
  const instance = {
    schemaVersion: 2,
    instanceId: 'inst_0123456789abcdef01234567',
    user: process.env.USER ?? 'user',
    backend: 'systemd',
    services: { manager: 'clashtui-manager', core: 'clashtui-mihomo' },
    endpoints: { controller: '127.0.0.1:19090', mixedPort: 7890 },
    createdAt: now,
  };
  writeFileSync(join(instanceRoot, 'instance.json'), serializeInstance(instance), {
    mode: 0o600,
  });
  mkdirSync(join(instanceRoot, 'state'), { recursive: true });
  writeFileSync(
    join(instanceRoot, 'state', 'current.json'),
    serializeStateV2({
      schemaVersion: 2,
      revision: 4,
      activeProfileId: null,
      activeGenerationId: null,
      lastCommittedOperationId: null,
      updatedAt: now,
      profiles: {},
    }),
    { mode: 0o600 },
  );
  return instance;
}

async function stop(child) {
  if (child === undefined || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    new Promise((resolve) => setTimeout(resolve, 5_000)),
  ]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

async function waitFor(predicate, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return predicate();
}

const workspace = mkdtempSync(join(tmpdir(), 'clashtui-resource-'));
const instanceRoot = join(workspace, 'instance');
const runtimeRoot = join(workspace, 'runtime');
mkdirSync(instanceRoot, { recursive: true });
mkdirSync(runtimeRoot, { recursive: true });
const instance = prepareInstance(instanceRoot);
const report = {
  machine: {
    platform: process.platform,
    arch: process.arch,
    node: process.versions.node,
    cpus: (await import('node:os')).cpus().length,
  },
  settings: { idleSeconds, warmupSeconds, sampleMs },
  manager: null,
  tui: null,
  script: null,
  core: null,
  stress: null,
  history: null,
  limits: {
    managerIdleRssMiB: 128,
    managerIdleCpuPercent: 0.5,
    historyRecords: 1000,
    historyBytes: 10 * 1024 * 1024,
    clientQueueItems: 256,
  },
  coreStatus: 'unavailable: no isolated core binary was provided; not measured',
  historyStatus:
    'bounded by OperationStore tests (1000 records / 10 MiB) and client queues (256); this report does not claim a 24-hour run',
};

let daemon;
try {
  daemon = spawn(process.execPath, [join(root, 'dist', 'daemon', 'main.js'), `--config-dir=${instanceRoot}`], {
    env: { ...process.env, XDG_RUNTIME_DIR: runtimeRoot },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  daemon.stderr.setEncoding('utf8');
  daemon.stderr.on('data', (chunk) => (stderr += chunk));
  const runtimeDir = join(runtimeRoot, 'clashtui', instance.instanceId);
  const socketPath = join(runtimeDir, 'control.sock');
  const tokenPath = join(runtimeDir, 'control.token');
  if (!(await waitFor(() => existsSync(socketPath) && existsSync(tokenPath)))) {
    throw new Error(`daemon did not start: ${stderr}`);
  }
  await new Promise((resolve) => setTimeout(resolve, warmupSeconds * 1000));
  report.manager = await sample(daemon.pid, idleSeconds * 1000, 'manager idle');

  const token = readFileSync(tokenPath, 'utf8').trim();
  const client = new IpcClient({ socketPath, token });
  const before = readProc(daemon.pid);
  for (let index = 0; index < 200; index += 1) await client.status();
  const after = readProc(daemon.pid);
  report.stress = {
    requests: 200,
    rssBeforeBytes: before?.rssBytes ?? null,
    rssAfterBytes: after?.rssBytes ?? null,
    rssDeltaBytes: before && after ? after.rssBytes - before.rssBytes : null,
    note: 'short controlled status load, not a 24-hour run',
  };

  const tuiHost = spawn(
    'script',
    ['-qefc', `${process.execPath} ${join(root, 'test', 'fixtures', 'v2-tui-fixture.mjs')}`, '/dev/null'],
    { env: { ...process.env, TERM: 'xterm-256color' }, stdio: ['ignore', 'ignore', 'ignore'] },
  );
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const tuiPid = childPids(tuiHost.pid)[0] ?? tuiHost.pid;
  report.tui = await sample(tuiPid, 8_000, 'TUI fixture');
  try {
    process.kill(tuiPid, 'SIGTERM');
  } catch {}
  await new Promise((resolve) => setTimeout(resolve, 500));
  try {
    process.kill(tuiPid, 'SIGKILL');
  } catch {}
  await stop(tuiHost);

  const script = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  report.script = await sample(script.pid, 5_000, 'script child');
  await stop(script);

  // Controlled history pressure: 1200 completed operations, then prune.
  const historyRoot = join(workspace, 'history');
  mkdirSync(historyRoot, { recursive: true });
  let historyClock = Date.parse(now);
  const history = new OperationStore(historyRoot, {
    now: () => new Date((historyClock += 1000)),
  });
  const epoch = (await history.ensureEpoch()).epoch;
  for (let index = 0; index < 1200; index += 1) {
    const operationId = `op_${epoch}_${index.toString(16).padStart(24, '0')}`;
    await history.accept({
      operationId,
      kind: 'profile.apply',
      params: { index },
      expectedRevision: null,
    });
    await history.finish(operationId, 'succeeded');
  }
  const pruned = await history.prune();
  report.history = {
    accepted: 1200,
    kept: pruned.kept,
    bytes: pruned.bytes,
    removed: pruned.removed.length,
    note: 'completed-record retention pressure at the 1000-record limit',
  };

  report.pass = {
    managerRss: report.manager.peakRssMiB <= 128,
    managerCpu: report.manager.averageCpuPercent <= 0.5,
    historyRecords: pruned.kept <= 1000,
    historyBytes: pruned.bytes <= 10 * 1024 * 1024,
  };
} finally {
  await stop(daemon);
  if (!keep) rmSync(workspace, { recursive: true, force: true });
}

if (json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(JSON.stringify(report, null, 2));
  console.error(`resource workspace: ${keep ? workspace : '(removed)'}`);
}
