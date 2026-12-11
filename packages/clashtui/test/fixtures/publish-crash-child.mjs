#!/usr/bin/env node
/**
 * Child process for the publish crash-boundary tests (task 2.5).
 *
 * Usage:
 *   publish-crash-child.mjs <root> <generationId> <operationId> <crashPoint> <pointerBase64|-> <revision>
 *
 * The parent has already prepared the state, the generations and (optionally)
 * the operation record. This child re-attaches to the prepared generation
 * without re-running a script, then kills itself (SIGKILL) at the named
 * boundary, exactly like a daemon crash.
 */

import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';

import {
  generationConfigPath,
  generationDir,
  generationManifestPath,
  publishGeneration,
  readGenerationManifest,
} from '../../dist/index.js';

const [
  root,
  generationId,
  operationId,
  crashPoint,
  pointerEncoded,
  revisionRaw,
] = process.argv.slice(2);

if (root === undefined || generationId === undefined || operationId === undefined) {
  process.stderr.write('usage: publish-crash-child.mjs <root> <gen> <op> <point> <ptr|-> <rev>\n');
  process.exit(2);
}

const expectedPointer =
  pointerEncoded === '-' ? null : Buffer.from(pointerEncoded, 'base64').toString('utf8');
const expectedRevision = Number(revisionRaw);

function crash(point) {
  if (point === crashPoint) {
    process.kill(process.pid, 'SIGKILL');
  }
}

const manifest = readGenerationManifest(root, generationId);
const configPath = generationConfigPath(root, generationId);
const configText = readFileSync(configPath, 'utf8');

const generation = {
  generationId,
  directory: generationDir(root, generationId),
  configPath,
  manifestPath: generationManifestPath(root, generationId),
  manifest,
  candidate: parseYaml(configText),
  configText,
  configDigest: manifest.configDigest,
};

const runtime = {
  check: async () => {},
  reload: async () => {},
  restart: async () => {},
  health: async () => ({ apiHealthy: true, switchConfirmed: true }),
  isCoreRunning: async () => true,
};

try {
  await publishGeneration({
    instanceRoot: root,
    generation,
    operationId,
    expectedRevision,
    expectedPointer,
    mode: 'manual',
    requiresRestart: false,
    runtime,
    hooks: {
      beforeJournal: () => crash('beforeJournal'),
      beforePointer: () => crash('beforePointer'),
      afterPointer: () => crash('afterPointer'),
      beforeStateCommit: () => crash('beforeStateCommit'),
      afterStateCommit: () => crash('afterStateCommit'),
      beforeJournalClear: () => crash('beforeJournalClear'),
    },
  });
  process.stdout.write('COMPLETED\n');
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
}
