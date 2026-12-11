#!/usr/bin/env node
/**
 * Re-verify a rendered monthly report against the raw collection.
 *
 * The builder already verifies; this is the independent gate the workflow can
 * run before committing, so a hand-edited report cannot smuggle an uncollected
 * citation past it. Exit code 1 lists every entry that fails.
 */

import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';

import { readRawDir } from './raw-dir.mjs';

const USAGE = `用法：node scripts/radar/verify.mjs --raw <dir> --report <file.md>

检查报告中每个条目的 链接 与 原文 是否能在 raw 采集产物中字面找到。
全部通过退出码为 0；任何一条找不到即退出码 1 并列出。

  --raw     采集产物目录（*.json 或 raw/*.json）
  --report  要校验的月报文件
  --help    显示本用法
`;

const { values } = parseArgs({
  options: {
    raw: { type: 'string' },
    report: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
  strict: true,
});

if (values.help || !values.raw || !values.report) {
  process.stdout.write(USAGE);
  process.exit(values.help ? 0 : 1);
}

const { buildCorpus, checkExplanation } = await import('../../dist/index.js');

const corpus = buildCorpus(await readRawDir(values.raw));
const text = await readFile(values.report, 'utf8');

const blocks = text.split(/^###\s+/m).slice(1);
let checked = 0;
const problems = [];
for (const block of blocks) {
  const id = block.split('\n', 1)[0].trim();
  const link = /^-\s*链接：\s*(\S+)/m.exec(block)?.[1] ?? null;
  const excerpt = /^-\s*原文：\s*(.*)$/m.exec(block)?.[1] ?? null;
  const carried = /^-\s*承接：/m.test(block);
  if (link === null || carried) continue;
  checked += 1;
  if (!corpus.urls.has(link)) problems.push(`${id}: 链接不在 raw 中 ${link}`);
  if (excerpt === null || excerpt.trim() === '') {
    problems.push(`${id}: 缺少原文摘录`);
  } else if (!corpus.texts.some((t) => t.includes(excerpt))) {
    problems.push(`${id}: 原文摘录无法在 raw 中逐字找到`);
  }
  const explanation = /^-\s*解释：\s*(.*)$/m.exec(block)?.[1] ?? null;
  if (explanation !== null) {
    // The same rule the builder applies: a sentence the record cannot carry is
    // not allowed to sit in a committed report either.
    const check = checkExplanation(explanation, corpus.evidenceByUrl.get(link) ?? [], corpus);
    if (check.rejection !== null) problems.push(`${id}: 解释未通过原文校验（${check.rejection}）`);
  }
}

if (problems.length > 0) {
  console.error(`verify: ${problems.length} 处不可核实`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`verify: ${checked} 个条目全部可在 raw 中核实`);
