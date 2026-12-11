#!/usr/bin/env node
/**
 * Linux install/launch path for the compiled TypeScript package.
 *
 * Builds the package (unless a prebuilt tarball is supplied), packs only the
 * declared `files`, installs the tarball into an npm prefix with production
 * dependencies, and verifies the installed `clashtui` entry point.
 *
 * Usage:
 *   node scripts/install-linux.mjs [--prefix DIR] [--tarball FILE]
 *                                  [--no-build] [--dry-run]
 */

import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

function fail(message) {
  console.error(`install-linux: ${message}`);
  process.exit(1);
}

function usage() {
  console.log(`Usage: node scripts/install-linux.mjs [options]

Options:
  --prefix DIR    npm install prefix (default: ~/.local)
  --tarball FILE  install an existing packed tarball instead of building
  --no-build      do not run npm run build (dist must already exist)
  --dry-run       print the commands without changing the filesystem
  -h, --help      show this help
`);
}

function parseArgs(argv) {
  const options = {
    prefix: join(process.env.HOME ?? '', '.local'),
    tarball: undefined,
    build: true,
    dryRun: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--prefix') {
      const value = argv[++index];
      if (value === undefined) fail('--prefix requires a directory');
      options.prefix = value;
    } else if (arg === '--tarball') {
      const value = argv[++index];
      if (value === undefined) fail('--tarball requires a file');
      options.tarball = value;
    } else if (arg === '--no-build') {
      options.build = false;
    } else if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '-h' || arg === '--help') {
      usage();
      process.exit(0);
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }
  return options;
}

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    cwd: options.cwd ?? root,
    encoding: 'utf8',
    stdio: options.stdio ?? ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...(options.env ?? {}) },
  });
}

const options = parseArgs(process.argv.slice(2));
if (process.platform !== 'linux') fail('this installer targets Linux');
const nodeMajor = Number(process.versions.node.split('.')[0]);
if (!Number.isInteger(nodeMajor) || nodeMajor < 22) {
  fail(`Node.js >= 22 is required (found ${process.versions.node})`);
}
const prefix = resolve(options.prefix.replace(/^~(?=\/|$)/, process.env.HOME ?? '~'));
const binPath = join(prefix, 'bin', 'clashtui');
const daemonPath = join(prefix, 'bin', 'clashtui-daemon');

if (options.dryRun) {
  console.log(`would build: npm run build`);
  console.log(`would pack: npm pack --pack-destination <tmpdir>`);
  console.log(
    `would install: npm install --global --prefix ${prefix} --omit=dev <tarball>`,
  );
  console.log(`would verify: ${binPath} --version`);
  process.exit(0);
}

let temporaryDirectory;
let tarball = options.tarball;
try {
  if (tarball === undefined) {
    if (options.build) {
      console.log('Building dist/ ...');
      run('npm', ['run', 'build'], { stdio: ['ignore', 'inherit', 'inherit'] });
    }
    if (!existsSync(join(root, 'dist', 'cli.js'))) {
      fail('dist/cli.js is missing; run without --no-build');
    }
    temporaryDirectory = mkdtempSync(join(tmpdir(), 'clashtui-pack-'));
    console.log('Packing production files ...');
    const packed = run('npm', [
      'pack',
      '--pack-destination',
      temporaryDirectory,
    ]).trim().split('\n').filter(Boolean).at(-1);
    if (packed === undefined) fail('npm pack did not return a filename');
    tarball = join(temporaryDirectory, packed);
  }
  tarball = resolve(tarball);
  if (!existsSync(tarball)) fail(`tarball not found: ${tarball}`);

  mkdirSync(prefix, { recursive: true });
  console.log(`Installing into ${prefix} ...`);
  run(
    'npm',
    [
      'install',
      '--global',
      '--prefix',
      prefix,
      '--omit=dev',
      '--no-audit',
      '--no-fund',
      tarball,
    ],
    { stdio: ['ignore', 'inherit', 'inherit'] },
  );
  if (!existsSync(binPath)) fail(`installed entry point is missing: ${binPath}`);
  if (!existsSync(daemonPath)) {
    fail(`installed daemon entry point is missing: ${daemonPath}`);
  }
  chmodSync(binPath, 0o755);
  chmodSync(daemonPath, 0o755);

  const isolated = mkdtempSync(join(tmpdir(), 'clashtui-install-check-'));
  const version = run(binPath, ['--version'], {
    env: { CLASHTUI_INSTANCE: isolated },
  }).trim();
  if (!version.startsWith('clashtui ')) {
    fail(`unexpected --version output: ${version}`);
  }
  // The installed artifact must carry no retired runtime module: that is the
  // release contract, and a stray file here means the package shipped it.
  const installedDist = join(prefix, 'lib', 'node_modules', 'clashtui', 'dist');
  for (const gone of [
    join('config', 'schema.js'),
    join('config', 'state.js'),
    join('config', 'install.js'),
    join('migration', 'legacy.js'),
    join('profile', 'ops.js'),
    join('tui', 'app.js'),
  ]) {
    if (existsSync(join(installedDist, gone))) {
      fail(`installed package still ships the retired module dist/${gone}`);
    }
  }
  // A retired verb must be refused by the installed CLI, not silently accepted.
  const retired = spawnSync(binPath, ['profile', 'select'], {
    encoding: 'utf8',
    env: { ...process.env, CLASHTUI_INSTANCE: isolated },
    timeout: 20_000,
  });
  if (retired.status === 0) {
    fail('the installed CLI still runs the retired `profile select`');
  }
  if (!`${retired.stdout ?? ''}${retired.stderr ?? ''}`.match(/removed|no longer|retired|Unknown|invalid/i)) {
    fail(
      `the installed CLI did not explain the retired command: ${retired.stdout}${retired.stderr}`,
    );
  }
  // A management command against a directory that is not an instance must fail
  // with the stable message and write nothing.
  const listing = spawnSync(binPath, ['profile', 'list'], {
    encoding: 'utf8',
    env: { ...process.env, CLASHTUI_INSTANCE: isolated },
    timeout: 20_000,
  });
  if (listing.status === 0) fail('profile list succeeded without a managed instance');
  if (!`${listing.stdout}${listing.stderr}`.includes('no managed instance at')) {
    fail(`profile list did not report the missing instance: ${listing.stdout}${listing.stderr}`);
  }
  // The daemon must resolve its own entry and dependencies after a clean prefix
  // install. A missing instance is a normal startup refusal, not a
  // module-resolution crash, and this never touches a live instance.
  const daemonCheck = spawnSync(daemonPath, [`--instance=${isolated}`], {
    encoding: 'utf8',
    env: { ...process.env, CLASHTUI_INSTANCE: isolated },
    timeout: 10_000,
  });
  const daemonOutput = `${daemonCheck.stdout ?? ''}${daemonCheck.stderr ?? ''}`;
  if (daemonCheck.error !== undefined) {
    fail(`installed daemon could not start: ${daemonCheck.error.message}`);
  }
  if (daemonCheck.status === 0) {
    fail('installed daemon unexpectedly started from an empty instance');
  }
  if (!daemonOutput.includes('clashtui daemon:')) {
    fail(`installed daemon did not report a startup error: ${daemonOutput}`);
  }
  if (daemonOutput.includes('ERR_MODULE_NOT_FOUND')) {
    fail(`installed daemon could not resolve its modules: ${daemonOutput}`);
  }
  rmSync(isolated, { recursive: true, force: true });
  console.log(`Installed ${version} -> ${binPath}`);
  console.log(`Installed daemon -> ${daemonPath}`);
  console.log(
    `Add ${join(prefix, 'bin')} to PATH if it is not already present.`,
  );
  console.log('The TUI starts with `clashtui` in a real terminal.');
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  fail(message);
} finally {
  if (temporaryDirectory !== undefined) {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}
