/**
 * Remove build outputs and incremental build state.
 */

import { readdir, rm } from 'node:fs/promises';

const root = new URL('../', import.meta.url);

for (const entry of await readdir(root)) {
  if (entry === 'dist' || entry === 'dist-test' || entry.endsWith('.tsbuildinfo')) {
    await rm(new URL(entry, root), { recursive: true, force: true });
  }
}
