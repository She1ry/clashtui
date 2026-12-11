#!/usr/bin/env node
/**
 * Thin shell: read raw collection, build + render the monthly digest, write it.
 * The model layer is wired here explicitly (createLlmAssembly) so the
 * "optional dependency nobody plugged in" failure from docs/PITFALLS.md cannot
 * happen silently.
 */

import { parseArgs } from 'node:util';
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { readRawDir } from './raw-dir.mjs';

const USAGE = `用法：node scripts/radar/digest.mjs --raw <dir> --out <dir> [--month YYYY-MM]

只读取 <dir> 下的采集产物（<dir>/*.json 或 <dir>/raw/*.json），生成
<out>/<month>.md。同一份 raw 重跑得到相同的条目与 ID。

  --raw     采集产物目录（collect.mjs 的输出目录或其 raw 子目录）
  --out     月报目录（通常是 docs/radar）
  --month   目标月份 YYYY-MM（默认：当前 UTC 月）
  --help    显示本用法
`;

const { values } = parseArgs({
  options: {
    raw: { type: 'string' },
    out: { type: 'string' },
    month: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
  strict: true,
});

if (values.help || !values.raw || !values.out) {
  process.stdout.write(USAGE);
  process.exit(values.help ? 0 : 1);
}

const {
  buildCorpus,
  buildDigest,
  createLlmAssembly,
  explainEntries,
  monthWindow,
  parsePriorDigest,
  renderDigest,
  withExplanations,
} = await import('../../dist/index.js');

const month = values.month ?? new Date().toISOString().slice(0, 7);
monthWindow(month);

const raw = await readRawDir(values.raw);

// Human review lines and already-expanded items survive regeneration.
let prior = [];
const carried = [];
const MONTH_FILE = /^(\d{4}-\d{2})\.md$/;
try {
  for (const name of (await readdir(values.out)).sort()) {
    const match = MONTH_FILE.exec(name);
    if (match === null) continue;
    const text = await readFile(join(values.out, name), 'utf8');
    if (match[1] === month) prior = parsePriorDigest(text);
    if (match[1] < month) {
      for (const line of text.split('\n')) {
        const heading = /^###\s+R-(\d{4})-(\d{2})-([0-9a-f]{6})\b/.exec(line.trim());
        if (heading !== null) {
          carried.push({
            hash: heading[3],
            month: `${heading[1]}-${heading[2]}`,
            id: `R-${heading[1]}-${heading[2]}-${heading[3]}`,
          });
        }
      }
    }
  }
} catch {
  // No report directory yet: nothing reviewed, nothing carried.
}

const digest = buildDigest({
  month,
  generatedAt: new Date().toISOString(),
  raw,
  prior,
  carried,
});

const { config, deps } = createLlmAssembly(process.env);
const outcome = await explainEntries(config, digest.entries, deps);
const explained = withExplanations(digest.entries, outcome.explanations, buildCorpus(raw));
const final = {
  ...digest,
  entries: explained.entries,
  stats: {
    ...digest.stats,
    llm: outcome.llm,
    droppedExplanations: explained.dropped.length,
  },
};

await mkdir(values.out, { recursive: true });
const target = join(values.out, `${month}.md`);
await writeFile(target, renderDigest(final, prior), 'utf8');
console.log(
  `digest: ${final.entries.length} 条 / 截断 ${final.stats.truncated} / 引用丢弃 ${final.stats.droppedCitations} / 解释丢弃 ${final.stats.droppedExplanations} / 模型 ${final.stats.llm} → ${target}`,
);
for (const drop of explained.dropped) {
  console.log(`  解释被丢弃 ${drop.id}: ${drop.reason}`);
}
