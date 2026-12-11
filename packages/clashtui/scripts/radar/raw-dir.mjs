/**
 * One reader for the collection artifacts, shared by the digest and the verifier.
 *
 * Both accept either the collect output directory or its `raw/` subdirectory,
 * and both must read the same files in the same order — a second copy of this
 * loop is how the two stages drift into disagreeing about what "raw" is.
 */

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Read every `*.json` under `dir`, falling back to `dir/raw` once. */
export async function readRawDir(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    throw new Error(`raw 目录不可读: ${dir}`);
  }
  const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.json'));
  if (files.length === 0) {
    const nested = join(dir, 'raw');
    if (nested === dir) throw new Error(`raw 目录中没有 *.json: ${dir}`);
    try {
      return await readRawDir(nested);
    } catch {
      throw new Error(`raw 目录中没有 *.json: ${dir}`);
    }
  }
  const out = [];
  for (const file of files.sort((a, b) => a.name.localeCompare(b.name))) {
    out.push(JSON.parse(await readFile(join(dir, file.name), 'utf8')));
  }
  return out;
}
