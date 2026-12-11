/**
 * Digest stage: turn collected `raw` files into one monthly markdown issue.
 *
 * Everything in this module is deterministic. It decides what is relevant
 * (declared keywords), how much of it fits (per-source quota), and how a rerun
 * keeps the same identity for the same item (content-derived ids). Human review
 * lines written into an earlier copy of the issue are recovered and re-emitted
 * here, because the point of the report is the decision, not the text.
 *
 * The renderer never paraphrases: `excerpt` is a literal slice of the collected
 * body, so the citation check in `citations.ts` can be a plain substring test.
 */

import { createHash } from 'node:crypto';

import { buildCorpus, verifyEntries } from './citations.js';

import type {
  Digest,
  DigestEntry,
  DigestEntryKind,
  DigestStats,
  PriorReview,
  RawSourceFile,
  SourceSpec,
  SourceStatus,
  SourceStatusKind,
  Window,
} from './types.js';

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const MAX_EXCERPT = 300;
const MAX_TITLE = 120;

export interface CarryOver {
  /** Content hash without the month prefix. */
  readonly hash: string;
  readonly month: string;
  readonly id: string;
}

export interface BuildDigestInput {
  readonly month: string;
  readonly generatedAt: string;
  readonly raw: readonly RawSourceFile[];
  /** Review lines recovered from a previously rendered copy of this month. */
  readonly prior?: readonly PriorReview[];
  /** Entries already expanded by earlier issues, keyed by content hash. */
  readonly carried?: readonly CarryOver[];
  readonly llm?: DigestStats['llm'];
}

/** Half-open natural-month window. `2026-12` covers `[12-01, 01-01)`. */
export function monthWindow(month: string): Window {
  const match = MONTH.exec(month);
  if (match === null) throw new Error(`invalid month ${JSON.stringify(month)}; expected YYYY-MM`);
  const year = Number(match[1]);
  const monthIndex = Number(match[2]);
  const start = new Date(Date.UTC(year, monthIndex - 1, 1));
  const end = new Date(Date.UTC(year, monthIndex, 1));
  return { id: month, start: start.toISOString(), end: end.toISOString() };
}

function normalizeTitle(title: string): string {
  return title.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE);
}

/**
 * Content hash used for identity and cross-month carry-over.
 *
 * Excludes the month on purpose: the same release must be recognisable next
 * month, while the rendered id still carries the month it was first reported.
 */
export function entryHash(
  slug: string,
  kind: DigestEntryKind,
  version: string,
  title: string,
): string {
  return createHash('sha1')
    .update(`${slug}|${kind}|${version}|${normalizeTitle(title)}`)
    .digest('hex')
    .slice(0, 6);
}

function inWindow(iso: string, window: Window): boolean {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return false;
  return at >= Date.parse(window.start) && at < Date.parse(window.end);
}

function firstLine(text: string, max = MAX_EXCERPT): string {
  const line = text
    .split('\n')
    .map((candidate) => candidate.trim())
    .find((candidate) => candidate.length > 0);
  return (line ?? '').slice(0, max);
}

function keywordsIn(text: string, keywords: readonly string[]): readonly string[] {
  const haystack = text.toLowerCase();
  return keywords.filter((keyword) => haystack.includes(keyword));
}

interface Candidate {
  readonly slug: string;
  readonly kind: DigestEntryKind;
  readonly version: string;
  readonly title: string;
  readonly url: string;
  readonly excerpt: string;
  readonly publishedAt: string;
  readonly matched: readonly string[];
}

function candidatesOf(
  spec: SourceSpec,
  raw: RawSourceFile,
  window: Window,
): readonly Candidate[] {
  const found: Candidate[] = [];

  for (const release of raw.releases) {
    if (!inWindow(release.publishedAt, window)) continue;
    const title = `${release.name === release.tag ? release.tag : `${release.name} (${release.tag})`}${release.prerelease ? ' · pre-release' : ''}`;
    const matched = keywordsIn(`${release.name}\n${release.body}`, spec.keywords);
    if (matched.length === 0) continue;
    found.push({
      slug: spec.slug,
      kind: 'release',
      version: release.tag,
      title: title.slice(0, MAX_TITLE),
      url: release.url,
      excerpt: firstLine(release.body),
      publishedAt: release.publishedAt,
      matched,
    });
  }

  for (const commit of raw.commits) {
    if (!inWindow(commit.committedAt, window)) continue;
    const matched = keywordsIn(commit.message, spec.keywords);
    if (matched.length === 0) continue;
    found.push({
      slug: spec.slug,
      kind: 'commit',
      version: commit.sha,
      // The raw file keeps the whole message; what is shown is a digest choice.
      title: firstLine(commit.message, MAX_TITLE),
      url: commit.url,
      excerpt: firstLine(commit.message),
      publishedAt: commit.committedAt,
      matched,
    });
  }

  return found;
}

function statusOf(
  spec: SourceSpec,
  raw: RawSourceFile,
  matched: number,
  shown: number,
): SourceStatus {
  const facts: string[] = [];
  let kind: SourceStatusKind = 'ok';

  const unreadable = raw.fullName === null && raw.errors.length > 0;
  const first = raw.errors[0];
  if (unreadable && first !== undefined) {
    kind = 'unavailable';
    facts.push(`无法读取：${first.kind}${first.status === null ? '' : ` ${first.status}`}（${first.message}）`);
    if (raw.errors.length > 1) facts.push(`另有 ${raw.errors.length - 1} 次失败`);
  }

  if (raw.archived === true) {
    if (kind === 'ok') kind = 'archived';
    facts.push('仓库已归档');
  }

  if (raw.renamed) {
    if (kind === 'ok') kind = 'renamed';
    facts.push(`已改名：配置 ${spec.repo} → 实际 ${raw.fullName ?? '未知'}`);
  }

  if (raw.stale) {
    if (kind === 'ok') kind = 'stale';
    facts.push(`超过 ${spec.staleAfterDays} 天无推送（最近 ${raw.pushedAt ?? '未知'}）`);
  }

  if (!unreadable && raw.errors.length > 0) {
    facts.push(`${raw.errors.length} 次请求失败（${raw.errors.map((error) => error.kind).join(', ')}）`);
  }

  facts.push(`窗口内命中 ${matched} 条，显示 ${shown} 条`);

  return {
    slug: spec.slug,
    repo: spec.repo,
    fullName: raw.fullName,
    kind,
    detail: facts.join('；'),
    pushedAt: raw.pushedAt,
    archived: raw.archived === true,
    matched,
    shown,
    truncated: matched - shown,
  };
}

function sortByPublishedAt(a: Candidate, b: Candidate): number {
  return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
}

/** Build the digest value. Pure: same inputs, same output. */
export function buildDigest(input: BuildDigestInput): Digest {
  const window = monthWindow(input.month);
  const priorById = new Map((input.prior ?? []).map((review) => [review.id, review]));
  const carriedByHash = new Map((input.carried ?? []).map((carry) => [carry.hash, carry]));

  const sources: SourceStatus[] = [];
  const entries: DigestEntry[] = [];
  const seen = new Set<string>();
  let candidates = 0;
  let matchedTotal = 0;
  let shownTotal = 0;

  for (const raw of input.raw) {
    const spec = raw.spec;
    const candidatesForSource = [...candidatesOf(spec, raw, window)].sort(sortByPublishedAt);
    candidates += candidatesForSource.length;
    matchedTotal += candidatesForSource.length;

    let shown = 0;
    for (const candidate of candidatesForSource) {
      const hash = entryHash(candidate.slug, candidate.kind, candidate.version, candidate.title);
      if (seen.has(hash)) continue;
      seen.add(hash);
      if (shown >= spec.quota) continue;
      shown += 1;

      const carry = carriedByHash.get(hash);
      // The same item keeps the id it was first reported under: a cross-month
      // repeat is one entry, not a second entry with a second id.
      const id = carry === undefined ? `R-${input.month}-${hash}` : carry.id;
      const review = priorById.get(id);
      const changed =
        review !== undefined &&
        review.marks.length > 0 &&
        review.excerpt !== null &&
        review.excerpt !== candidate.excerpt;

      entries.push({
        id,
        slug: candidate.slug,
        kind: candidate.kind,
        title: candidate.title,
        url: candidate.url,
        excerpt: candidate.excerpt,
        publishedAt: candidate.publishedAt,
        matched: candidate.matched,
        explanation: null,
        carriedFrom: carry === undefined ? null : carry.id,
        changed,
      });
    }

    shownTotal += shown;
    sources.push(statusOf(spec, raw, candidatesForSource.length, shown));
  }

  // Verification runs inside the builder so a caller cannot forget it: an
  // unverifiable entry must never reach a rendered issue.
  const verified = verifyEntries(entries, buildCorpus(input.raw));

  return {
    month: input.month,
    generatedAt: input.generatedAt,
    window,
    sources,
    entries: verified.entries,
    stats: {
      candidates,
      matched: matchedTotal,
      shown: verified.entries.length,
      truncated: matchedTotal - verified.entries.length,
      droppedCitations: verified.dropped,
      droppedExplanations: 0,
      llm: input.llm ?? 'off',
    },
  };
}

/**
 * Recover human review lines from an issue that was already written.
 *
 * Only `- → ...` lines and the excerpt they refer to are read back; everything
 * else is regenerated. That keeps the human decision authoritative while the
 * machine keeps owning the facts.
 */
export function parsePriorDigest(text: string): readonly PriorReview[] {
  const reviews: PriorReview[] = [];
  let id: string | null = null;
  let excerpt: string | null = null;
  let marks: string[] = [];

  const flush = (): void => {
    if (id === null) return;
    reviews.push({ id, marks, excerpt });
  };

  for (const line of text.split('\n')) {
    const heading = /^###\s+(R-\d{4}-\d{2}-[0-9a-f]{6})\b/.exec(line.trim());
    if (heading !== null) {
      flush();
      id = heading[1] ?? null;
      excerpt = null;
      marks = [];
      continue;
    }
    if (id === null) continue;
    const source = /^-\s*原文：\s*(.*)$/.exec(line.trim());
    if (source !== null) {
      excerpt = source[1] ?? null;
      continue;
    }
    const mark = /^-?\s*→\s*(.+)$/.exec(line.trim());
    if (mark !== null) marks.push((mark[1] ?? '').trim());
  }
  flush();

  return reviews;
}

function markLines(marks: readonly string[]): string {
  if (marks.length === 0) return '- 处置：';
  return ['- 处置：', ...marks.map((mark) => `- → ${mark}`)].join('\n');
}

function renderSourceRow(status: SourceStatus): string {
  const name = status.fullName ?? status.repo;
  const pushed = status.pushedAt === null ? '未知' : status.pushedAt.slice(0, 10);
  return `| ${status.slug} | ${status.kind} | ${name} | ${pushed} | ${status.detail} |`;
}

function renderEntry(entry: DigestEntry, priorById: ReadonlyMap<string, PriorReview>): string {
  const marks = priorById.get(entry.id)?.marks ?? [];
  const heading = `### ${entry.id} · ${entry.slug} · ${entry.title}`;
  if (entry.carriedFrom !== null) {
    return [heading, `- 承接：${entry.carriedFrom}（已在上月展开，此处不重复）`, markLines(marks)].join('\n');
  }
  const lines = [
    heading,
    `- 原文：${entry.excerpt}`,
    `- 链接：${entry.url}`,
    `- 命中：${entry.matched.join(', ')}`,
  ];
  if (entry.explanation !== null) lines.push(`- 解释：${entry.explanation}`);
  if (entry.changed) lines.push('- 注意：原文已变化，原处置保留');
  lines.push(markLines(marks));
  return lines.join('\n');
}

/** Render the issue markdown. Review lines from `prior` are preserved by id. */
export function renderDigest(digest: Digest, prior: readonly PriorReview[] = []): string {
  const priorById = new Map(prior.map((review) => [review.id, review]));
  const llmLabel =
    digest.stats.llm === 'used'
      ? '已生成（每条解释必须引用原文链接）'
      : digest.stats.llm === 'unavailable'
        ? '未生成（已配置模型但调用失败）'
        : '未生成（未配置模型，本次只有原文摘录）';

  const header = [
    `# 生态月报 ${digest.month}`,
    '',
    `- 生成时间：${digest.generatedAt}`,
    `- 窗口：${digest.window.start} → ${digest.window.end}`,
    `- 解释性摘要：${llmLabel}`,
    `- 统计：候选 ${digest.stats.candidates} / 命中 ${digest.stats.matched} / 显示 ${digest.stats.shown} / 截断 ${digest.stats.truncated} / 引用丢弃 ${digest.stats.droppedCitations} / 解释丢弃 ${digest.stats.droppedExplanations}`,
    '',
    '阅读顺序：先看“源状态”确认数据可信，再看“条目”决定要不要跟进。条目只做原文摘录，不代替读原文。',
    '',
    '## 源状态',
    '',
    '| 源 | 状态 | 实际仓库 | 最近推送 | 说明 |',
    '| --- | --- | --- | --- | --- |',
    ...digest.sources.map(renderSourceRow),
    '',
    '## 条目',
    '',
  ];

  // "Nothing matched" and "everything matched but nothing survived verification"
  // are different months; saying the first when the second happened would hide
  // the verification failure behind a normal-looking report.
  const empty =
    digest.stats.matched === 0
      ? ['本月无命中项。所有源都可读时，这就是一个正常结论——不要为了填满格式去追加上游没有的变更。', '']
      : [
          `本月命中 ${digest.stats.matched} 条，但没有任何一条通过引用校验，因此没有可展示的条目。`,
          `被丢弃 ${digest.stats.droppedCitations} 条：条目的链接或原文摘录无法在本次 raw 采集产物中逐字找到。`,
          '这说明摘要与采集不一致，请先核对 raw 工件，不要据此得出“本月无变化”的结论。',
          '',
        ];

  const body = digest.entries.length === 0 ? empty : [...digest.entries.map((entry) => `${renderEntry(entry, priorById)}\n`)];

  const droppedExplanations =
    digest.stats.droppedExplanations > 0
      ? [
          `另有 ${digest.stats.droppedExplanations} 条模型解释未通过原文校验被丢弃（引用了未采集的链接、出现原文没有的事实，或没有逐字引用原文）；对应条目只保留原文摘录。`,
          '',
        ]
      : [];

  const footer = [
    '---',
    '',
    '人工回写：在条目下追加 `- → change <name>` 或 `- → rejected: <理由>`。重新生成时这些行按条目 ID 保留。',
    '',
  ];

  return [...header, ...body, ...droppedExplanations, ...footer].join('\n');
}
