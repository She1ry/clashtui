/**
 * Post-build step: make the compiled CLI and daemon entries directly
 * executable.
 *
 * `npm install` sets the executable bit from the `bin` field, but a release
 * tarball or a checkout that runs the files directly should not depend on
 * that. Windows has no meaningful mode bits, so the chmod is best-effort.
 */

import { chmod, readFile } from 'node:fs/promises';

for (const relative of ['../dist/cli.js', '../dist/daemon/main.js']) {
  const entry = new URL(relative, import.meta.url);
  const firstLine = (await readFile(entry, 'utf8')).split('\n', 1)[0] ?? '';
  if (firstLine !== '#!/usr/bin/env node') {
    throw new Error(
      `${relative} does not start with the expected shebang (got ${JSON.stringify(firstLine)})`,
    );
  }
  try {
    await chmod(entry, 0o755);
  } catch (error) {
    if (process.platform !== 'win32') throw error;
  }
}
