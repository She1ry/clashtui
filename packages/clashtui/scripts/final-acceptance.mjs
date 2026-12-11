#!/usr/bin/env node
/**
 * Final integration acceptance (OpenSpec task 5.1).
 *
 * Copies the package and its checked-in fixtures into a clean temporary tree,
 * performs a locked production/development install, runs the full CLI parity +
 * TUI PTY suite (fake controller, fake systemctl, isolated configs), installs
 * the resulting tarball into a separate prefix, and smoke-tests the installed
 * entry point. No live clashtui config or proxy is used.
 *
 * Usage: node scripts/final-acceptance.mjs [--keep]
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseChecksPassedSummary } from './acceptance-pty-summary.mjs';

const packageRoot = dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
const repoRoot = resolve(packageRoot, '..', '..');
const keep = process.argv.includes('--keep');
const workspace = mkdtempSync(join(tmpdir(), 'clashtui-acceptance-'));
const repo = join(workspace, 'repo');
const cleanPackage = join(repo, 'packages', 'clashtui');
const cache = join(workspace, 'npm-cache');
const prefix = join(workspace, 'prefix');
mkdirSync(cache, { recursive: true });

function copyRepository(source, destination) {
  cpSync(source, destination, {
    recursive: true,
    filter: (candidate) => {
      const rel = relative(source, candidate);
      if (rel === '') return true;
      const parts = rel.split('/');
      if (parts.includes('.git') || parts.includes('node_modules')) return false;
      if (parts.includes('dist') || parts.includes('target') || parts.includes('artifacts')) {
        return false;
      }
      if (rel.startsWith('packages/clashtui/src/generated')) return false;
      if (rel.endsWith('.tsbuildinfo')) return false;
      if (rel.includes('__pycache__')) return false;
      return true;
    },
  });
}

function hashTree(path) {
  const hash = createHash('sha256');
  const visit = (current) => {
    const entries = readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      const child = join(current, entry.name);
      if (entry.isDirectory()) visit(child);
      else if (statSync(child).isFile()) {
        hash.update(relative(path, child));
        hash.update(readFileSync(child));
      }
    }
  };
  visit(path);
  return hash.digest('hex');
}

function snapshotFixturesAndGoldens() {
  const protectedTrees = [
    'tests',
    'packages/clashtui/test/fixtures',
    'docs/ui-previews',
  ].filter((path) => existsSync(join(repo, path)));
  return Object.fromEntries(
    protectedTrees.map((path) => [path, hashTree(join(repo, path))]),
  );
}

function run(label, command, args, cwd) {
  console.error(`==> ${label}`);
  execFileSync(command, args, {
    cwd,
    stdio: 'inherit',
    env: {
      ...process.env,
      TERM: process.env.TERM ?? 'xterm-256color',
      npm_config_cache: cache,
    },
  });
}

try {
  copyRepository(repoRoot, repo);

  const fixturesBefore = snapshotFixturesAndGoldens();
  run('clean npm ci', 'npm', ['ci', '--no-audit', '--no-fund'], cleanPackage);
  run('typecheck', 'npm', ['run', 'typecheck'], cleanPackage);
  run('full CLI/TUI suite', 'npm', ['test'], cleanPackage);
  const fixturesAfter = snapshotFixturesAndGoldens();
  if (JSON.stringify(fixturesBefore) !== JSON.stringify(fixturesAfter)) {
    throw new Error('checked-in fixtures or golden baselines changed during acceptance');
  }
  if (existsSync(join(repo, 'target')) || existsSync(join(repo, 'Cargo.toml'))) {
    throw new Error('a Rust build path was recreated during acceptance');
  }

  const packDir = join(workspace, 'pack');
  mkdirSync(packDir, { recursive: true });
  run('pack production tarball', 'npm', ['pack', '--pack-destination', packDir], cleanPackage);
  const tarball = join(
    packDir,
    readdirSync(packDir).find((name) => name.endsWith('.tgz')) ?? '',
  );
  run(
    'install tarball into isolated prefix',
    process.execPath,
    [join(cleanPackage, 'scripts', 'install-linux.mjs'), '--no-build', '--tarball', tarball, '--prefix', prefix],
    cleanPackage,
  );
  const daemonPath = join(prefix, 'bin', 'clashtui-daemon');
  if (!existsSync(daemonPath)) throw new Error('installed daemon entry point is missing');
  const version = execFileSync(join(prefix, 'bin', 'clashtui'), ['--version'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      CLASHTUI_CONFIG_DIR: join(workspace, 'installed-config'),
    },
  }).trim();
  if (!version.startsWith('clashtui ')) {
    throw new Error(`unexpected installed version: ${version}`);
  }

  console.error('==> installed TUI PTY acceptance');
  const installedTui = execFileSync(
    'python3',
    [join(cleanPackage, 'test', 'tui-pty.py')],
    {
      cwd: cleanPackage,
      encoding: 'utf8',
      env: {
        ...process.env,
        CLASHTUI_TEST_CLI: join(prefix, 'bin', 'clashtui'),
      },
    },
  );
  let installedTuiSummary;
  try {
    installedTuiSummary = parseChecksPassedSummary(installedTui);
  } catch (error) {
    throw new Error(`installed TUI acceptance failed:\n${installedTui}`, { cause: error });
  }

  console.log(
    JSON.stringify(
      {
        cleanInstall: 'npm ci',
        typecheck: 'passed',
        suite: 'npm test (CLI parity + TUI PTY)',
        fixturesAndGoldens: 'unchanged',
        rustBuildPath: 'absent',
        installedVersion: version,
        installedDaemon: daemonPath,
        installedTui: installedTuiSummary,
        host: { platform: process.platform, arch: process.arch },
        workspace: keep ? workspace : '(removed)',
      },
      null,
      2,
    ),
  );
} finally {
  if (!keep) rmSync(workspace, { recursive: true, force: true });
}
