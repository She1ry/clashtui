#!/usr/bin/env node
/**
 * Thin shell: parse arguments, call dist/radar/collect. No logic here —
 * everything that needs testing lives in TypeScript and is type-checked.
 */

import { parseArgs } from 'node:util';

const USAGE = `用法：node scripts/radar/collect.mjs [--month YYYY-MM] [--out <dir>]

采集全部源（GitHub API），写入 <dir>/raw/<slug>.json。
不调用任何模型；失败的源也会落盘并在 errors 里记录原因。

  --month  采集窗口所属月份，决定提交拉取的下界（默认：当前 UTC 月）
  --out    输出目录（默认：仓库内 .radar-work）
  --help   显示本用法
`;

const { values } = parseArgs({
  options: { month: { type: 'string' }, out: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  strict: true,
});

if (values.help) {
  process.stdout.write(USAGE);
  process.exit(0);
}

const { SOURCES, collectAll, createCollectDeps, monthWindow } = await import('../../dist/index.js');

const month = values.month ?? new Date().toISOString().slice(0, 7);
const outDir = values.out ?? '.radar-work';
const window = monthWindow(month);

const files = await collectAll(SOURCES, createCollectDeps(process.env), {
  since: window.start,
  outDir,
});

const failed = files.filter((file) => file.errors.length > 0);
const renamed = files.filter((file) => file.renamed);
console.log(`collect: ${files.length} 个源 → ${outDir}/raw`);
if (renamed.length > 0) console.log(`改名: ${renamed.map((f) => f.spec.slug).join(', ')}`);
for (const file of failed) {
  console.log(`警告: ${file.spec.slug} 有 ${file.errors.length} 次请求失败（已记录进 raw）`);
}
