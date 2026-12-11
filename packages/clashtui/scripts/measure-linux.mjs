#!/usr/bin/env node
/**
 * Reproducible Linux size/build measurements for task 6.4.
 *
 * Creates an isolated clean source copy and an isolated npm cache, then
 * records:
 *   - cold `npm ci` duration and full development node_modules size;
 *   - `npm run build` duration and dist/ size/file count;
 *   - packed tarball size and file count;
 *   - production-only node_modules size;
 *   - installed prefix size and npm cache growth.
 *
 * Usage: node scripts/measure-linux.mjs [--json] [--keep]
 */

import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
const json = process.argv.includes('--json');
const keep = process.argv.includes('--keep');

function sizeBytes(path) {
  if (!existsSync(path)) return 0;
  const stat = statSync(path);
  if (stat.isFile()) return stat.size;
  if (!stat.isDirectory()) return 0;
  let total = 0;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    total += sizeBytes(join(path, entry.name));
  }
  return total;
}

function countFiles(path) {
  if (!existsSync(path)) return 0;
  const stat = statSync(path);
  if (stat.isFile()) return 1;
  if (!stat.isDirectory()) return 0;
  let total = 0;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    total += countFiles(join(path, entry.name));
  }
  return total;
}

function copyClean(source, destination) {
  cpSync(source, destination, {
    recursive: true,
    filter: (candidate) => {
      const rel = relative(source, candidate);
      if (rel === '') return true;
      const first = rel.split('/')[0];
      if (['node_modules', 'dist', 'artifacts'].includes(rel)) {
        return false;
      }
      if (rel === 'src/generated' || rel.startsWith('src/generated/')) {
        return false;
      }
      if (first === 'node_modules' || first === 'dist' || first === 'artifacts') {
        return false;
      }
      if (rel.endsWith('.tsbuildinfo')) return false;
      return true;
    },
  });
}

function timed(label, command, args, options = {}) {
  const started = process.hrtime.bigint();
  if (!json) console.error(`measure: ${label} ...`);
  execFileSync(command, args, {
    cwd: options.cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...(options.env ?? {}) },
  });
  const milliseconds = Number(process.hrtime.bigint() - started) / 1e6;
  return Math.round(milliseconds);
}

const temporary = mkdtempSync(join(tmpdir(), 'clashtui-measure-'));
const cleanA = join(temporary, 'full');
const cleanB = join(temporary, 'production');
const cache = join(temporary, 'npm-cache');
const prefix = join(temporary, 'prefix');
mkdirSync(cache, { recursive: true });
copyClean(packageRoot, cleanA);
copyClean(packageRoot, cleanB);

const npmEnv = { npm_config_cache: cache };
const result = {
  machine: {
    platform: process.platform,
    release: execFileSync('uname', ['-r'], { encoding: 'utf8' }).trim(),
    arch: process.arch,
    cpus: execFileSync('nproc', [], { encoding: 'utf8' }).trim(),
    node: process.versions.node,
    npm: execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim(),
  },
  cache: { emptyBytes: sizeBytes(cache) },
  full: {},
  build: {},
  production: {},
  installed: {},
};

try {
  result.full.npmCiMs = timed('full npm ci', 'npm', ['ci', '--no-audit', '--no-fund'], {
    cwd: cleanA,
    env: npmEnv,
  });
  result.full.nodeModulesBytes = sizeBytes(join(cleanA, 'node_modules'));
  result.full.nodeModulesFiles = countFiles(join(cleanA, 'node_modules'));
  result.cache.afterFullInstallBytes = sizeBytes(cache);

  execFileSync('npm', ['run', 'clean'], { cwd: cleanA, stdio: 'ignore' });
  result.build.buildMs = timed('npm run build', 'npm', ['run', 'build'], {
    cwd: cleanA,
    env: npmEnv,
  });
  result.build.distBytes = sizeBytes(join(cleanA, 'dist'));
  result.build.distFiles = countFiles(join(cleanA, 'dist'));

  const packDir = join(temporary, 'pack');
  mkdirSync(packDir, { recursive: true });
  const packedRaw = execFileSync(
    'npm',
    ['pack', '--pack-destination', packDir, '--json'],
    {
      cwd: cleanA,
      encoding: 'utf8',
      env: { ...process.env, ...npmEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const packed = JSON.parse(packedRaw)[0];
  result.build.tarball = packed.filename;
  result.build.tarballBytes = packed.size;
  result.build.tarballUnpackedBytes = packed.unpackedSize;
  result.build.tarballFiles = packed.entryCount;
  const tarball = join(packDir, packed.filename);

  result.production.npmCiMs = timed(
    'production npm ci',
    'npm',
    ['ci', '--omit=dev', '--no-audit', '--no-fund'],
    { cwd: cleanB, env: npmEnv },
  );
  result.production.nodeModulesBytes = sizeBytes(join(cleanB, 'node_modules'));
  result.production.nodeModulesFiles = countFiles(join(cleanB, 'node_modules'));

  result.cache.afterProductionInstallBytes = sizeBytes(cache);
  result.installed.installMs = timed(
    'global prefix install',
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
    { env: npmEnv, cwd: temporary },
  );
  result.installed.prefixBytes = sizeBytes(prefix);
  result.installed.prefixFiles = countFiles(prefix);
  result.installed.binBytes = sizeBytes(join(prefix, 'bin'));
  result.installed.version = execFileSync(join(prefix, 'bin', 'clashtui'), ['--version'], {
    encoding: 'utf8',
    env: { ...process.env, CLASHTUI_CONFIG_DIR: join(temporary, 'config') },
  }).trim();
} finally {
  if (!keep) rmSync(temporary, { recursive: true, force: true });
}

if (json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(JSON.stringify(result, null, 2));
  console.error(`measurement workspace: ${keep ? temporary : '(removed)'}`);
}
