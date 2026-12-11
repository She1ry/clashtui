/**
 * Citation integrity (tasks 4.1 - 4.2).
 *
 * The failure this file exists to prevent: a plausible-looking sentence with a
 * link that was never collected. The verifier must be a string comparison, so the
 * tests are string comparisons too — no model is asked to grade itself.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildCorpus,
  buildDigest,
  checkExplanation,
  renderDigest,
  scrubExplanation,
  verifyEntries,
  withExplanations,
} from '../dist/index.js';

const URL_KNOWN = 'https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.34';
const URL_FAKE = 'https://github.com/MetaCubeX/mihomo/releases/tag/v9.9.9';
const EXCERPT = 'fix: auto route rules for tun';

function raw() {
  return [
    {
      spec: {
        slug: 'mihomo',
        repo: 'MetaCubeX/mihomo',
        why: 'kernel contract',
        keywords: ['tun'],
        watchPaths: [],
        quota: 5,
        staleAfterDays: 90,
      },
      fetchedAt: '2026-12-01T03:00:00.000Z',
      fullName: 'MetaCubeX/mihomo',
      archived: false,
      pushedAt: '2026-11-28T10:00:00Z',
      renamed: false,
      stale: false,
      releases: [
        {
          tag: 'v1.19.34',
          name: 'v1.19.34',
          publishedAt: '2026-12-11T07:01:35Z',
          url: URL_KNOWN,
          body: EXCERPT,
          prerelease: false,
        },
      ],
      commits: [],
      errors: [],
    },
  ];
}

function entry(overrides = {}) {
  return {
    id: 'R-2026-12-abcdef',
    slug: 'mihomo',
    kind: 'release',
    title: 'v1.19.34',
    url: URL_KNOWN,
    excerpt: EXCERPT,
    publishedAt: '2026-12-11T07:01:35Z',
    matched: ['tun'],
    explanation: null,
    carriedFrom: null,
    changed: false,
    ...overrides,
  };
}

test('a fabricated link is dropped and counted', () => {
  const corpus = buildCorpus(raw());
  const result = verifyEntries([entry(), entry({ id: 'R-2026-12-000000', url: URL_FAKE })], corpus);

  assert.equal(result.entries.length, 1);
  assert.equal(result.dropped, 1);
  assert.equal(result.entries[0].url, URL_KNOWN);
});

test('an excerpt that is not a literal slice of the data is dropped', () => {
  const corpus = buildCorpus(raw());
  const result = verifyEntries(
    [entry({ excerpt: 'this sentence was written by a model, not by the release' })],
    corpus,
  );

  assert.equal(result.entries.length, 0);
  assert.equal(result.dropped, 1);
});

test('an entry with no excerpt cannot be verified', () => {
  const corpus = buildCorpus(raw());
  assert.equal(verifyEntries([entry({ excerpt: '   ' })], corpus).dropped, 1);
});

test('an explanation that cites an unknown link is cleared, the excerpt stays', () => {
  const corpus = buildCorpus(raw());
  const evidence = corpus.evidenceByUrl.get(URL_KNOWN) ?? [];

  assert.equal(scrubExplanation(`see ${URL_FAKE} for details`, evidence, corpus), null);
  assert.equal(
    scrubExplanation(`see ${URL_KNOWN} for details`, evidence, corpus),
    `see ${URL_KNOWN} for details`,
  );

  const scrubbed = withExplanations([entry()], new Map([['R-2026-12-abcdef', `see ${URL_FAKE}`]]), corpus);
  assert.equal(scrubbed.entries[0].explanation, null);
  assert.equal(scrubbed.entries[0].excerpt, EXCERPT);
  assert.deepEqual(scrubbed.dropped, [{ id: 'R-2026-12-abcdef', reason: 'uncollected_link' }]);
});

test('an explanation with a collected link still has to be carried by the record', () => {
  const corpus = buildCorpus(raw());
  const evidence = corpus.evidenceByUrl.get(URL_KNOWN) ?? [];
  assert.ok(evidence.includes(EXCERPT), 'the record that owns the link is the evidence');

  // A real link, an invented version: the sentence asserts something the record
  // does not say, so it goes and the entry keeps its excerpt.
  assert.deepEqual(
    checkExplanation(`v9.9.9 改变了 TUN 路由（${URL_KNOWN}）`, evidence, corpus),
    { explanation: null, rejection: 'ungrounded_fact' },
  );
  // Nothing quoted from the record at all.
  assert.deepEqual(
    checkExplanation('这会影响我们管理实例的方式', evidence, corpus),
    { explanation: null, rejection: 'no_verbatim_quote' },
  );
  // Quoted and grounded: it survives unchanged.
  const grounded = `原文 "${EXCERPT}" 说明 TUN 路由规则会变化`;
  assert.deepEqual(checkExplanation(grounded, evidence, corpus), {
    explanation: grounded,
    rejection: null,
  });
});

test('explanations are attached by id only', () => {
  const corpus = buildCorpus(raw());
  const explained = withExplanations(
    [entry()],
    new Map([
      ['R-2026-12-abcdef', `原文 "${EXCERPT}" 与我们的 TUN 处理一致`],
      ['R-2026-12-ffffff', 'belongs to another entry'],
    ]),
    corpus,
  );

  assert.equal(explained.entries[0].explanation, `原文 "${EXCERPT}" 与我们的 TUN 处理一致`);
  assert.deepEqual(explained.dropped, []);
});

test('the digest builder verifies on the way out', () => {
  const files = raw();
  // The keyword matches the release name while the body is empty, so this is a
  // real candidate with no verifiable excerpt: it must be dropped and counted,
  // never rendered.
  files[0].releases[0].name = 'tun mode rework';
  files[0].releases[0].body = '';

  const digest = buildDigest({
    month: '2026-12',
    generatedAt: '2026-12-01T03:00:00.000Z',
    raw: files,
  });

  assert.equal(digest.entries.length, 0);
  assert.equal(digest.stats.droppedCitations, 1);
  assert.match(renderDigest(digest), /引用丢弃 1/);
});
