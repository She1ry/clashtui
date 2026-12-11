/**
 * Digest behaviour (tasks 3.1 - 3.5).
 *
 * The properties that matter to a reader: an item belongs to exactly one month,
 * an id stays the same when the input is reordered, a quota does not silently
 * hide the fact that it truncated, an empty month says so, and a human review
 * line survives regeneration.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildDigest,
  parsePriorDigest,
  renderDigest,
} from '../dist/index.js';

const GENERATED = '2026-12-01T03:00:00.000Z';

function spec(overrides = {}) {
  return {
    slug: 'mihomo',
    repo: 'MetaCubeX/mihomo',
    why: 'kernel contract',
    keywords: ['tun', 'config'],
    watchPaths: [],
    quota: 3,
    staleAfterDays: 90,
    ...overrides,
  };
}

function release(overrides = {}) {
  const tag = overrides.tag ?? 'v1.19.34';
  return {
    tag,
    name: tag,
    publishedAt: '2026-12-11T07:01:35Z',
    url: 'https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.34',
    body: 'fix: auto route rules for tun',
    prerelease: false,
    ...overrides,
  };
}

function rawFile(overrides = {}, fileOverrides = {}) {
  const specValue = spec(overrides.spec);
  return {
    spec: specValue,
    fetchedAt: GENERATED,
    fullName: specValue.repo,
    archived: false,
    pushedAt: '2026-11-28T10:00:00Z',
    renamed: false,
    stale: false,
    releases: [],
    commits: [],
    errors: [],
    ...fileOverrides,
  };
}

function digestOf(raw, month = '2026-12', extra = {}) {
  return buildDigest({ month, generatedAt: GENERATED, raw, ...extra });
}

test('an item belongs to exactly one month', () => {
  const raw = [
    rawFile(
      {},
      {
        releases: [
          release({ tag: 'start', publishedAt: '2026-12-01T00:00:00.000Z' }),
          release({ tag: 'end', publishedAt: '2027-01-01T00:00:00.000Z' }),
          release({ tag: 'before', publishedAt: '2026-11-30T23:59:59.999Z' }),
        ],
      },
    ),
  ];

  const december = digestOf(raw, '2026-12');
  assert.deepEqual(
    december.entries.map((entry) => entry.title),
    ['start'],
    'the lower bound is inclusive and the upper bound is exclusive',
  );

  const january = digestOf(raw, '2027-01');
  assert.deepEqual(january.entries.map((entry) => entry.title), ['end']);
});

test('the same release is one entry with one stable id', () => {
  const duplicated = [
    rawFile({}, { releases: [release(), release()] }),
    rawFile(
      {},
      {
        releases: [
          release({ tag: 'v1.19.33', publishedAt: '2026-12-02T00:00:00Z' }),
          release(),
        ],
      },
    ),
  ];

  const first = digestOf([duplicated[0]]);
  const second = digestOf([duplicated[1]]);

  assert.equal(first.entries.length, 1);
  assert.equal(second.entries.length, 2);
  const id = second.entries.find((entry) => entry.title.includes('v1.19.34')).id;
  assert.equal(first.entries[0].id, id, 'id must not depend on position');
  assert.match(id, /^R-2026-12-[0-9a-f]{6}$/);
});

test('a quota truncates visibly instead of silently', () => {
  const releases = [1, 2, 3, 4].map((day) =>
    release({
      tag: `v1.0.${day}`,
      name: `v1.0.${day}`,
      publishedAt: `2026-12-0${day}T00:00:00Z`,
    }),
  );
  const digest = digestOf([rawFile({}, { releases })]);

  assert.equal(digest.entries.length, 3, 'quota is 3');
  assert.equal(digest.stats.matched, 4);
  assert.equal(digest.stats.truncated, 1);
  const status = digest.sources[0];
  assert.equal(status.matched, 4);
  assert.equal(status.shown, 3);
  assert.equal(status.truncated, 1);
  assert.deepEqual(
    digest.entries.map((entry) => entry.title),
    ['v1.0.4', 'v1.0.3', 'v1.0.2'],
    'the newest entries win when the quota cuts',
  );
});

test('a month whose only entries were dropped by verification says so', () => {
  // The keyword matches the release name while the body is empty, so the entry
  // is a real hit that no excerpt can verify.
  const raw = [rawFile({}, { releases: [release({ name: 'tun mode rework', body: '' })] })];
  const digest = digestOf(raw);
  const text = renderDigest(digest);

  assert.equal(digest.stats.matched, 1);
  assert.equal(digest.entries.length, 0);
  assert.equal(digest.stats.droppedCitations, 1);
  assert.doesNotMatch(text, /本月无命中项/, 'a month with dropped hits must not read as an empty month');
  assert.match(text, /没有任何一条通过引用校验/);
  assert.match(text, /被丢弃 1 条/);
});

test('a month with no keyword hit renders as an explicit empty result', () => {
  const digest = digestOf([
    rawFile({}, { releases: [release({ body: 'chore: bump go.mod' })] }),
  ]);
  const text = renderDigest(digest);

  assert.equal(digest.entries.length, 0);
  assert.match(text, /本月无命中项/);
  assert.doesNotMatch(text, /^### /m, 'no placeholder entries may be invented');
});

test('source status separates rename, archive, staleness and unreadability', () => {
  const digest = digestOf([
    rawFile({ spec: { slug: 'a', repo: 'x/a' } }, { renamed: true, fullName: 'x/a2' }),
    rawFile({ spec: { slug: 'b', repo: 'x/b' } }, { archived: true }),
    rawFile({ spec: { slug: 'c', repo: 'x/c' } }, { stale: true, pushedAt: '2026-01-01T00:00:00Z' }),
    rawFile(
      { spec: { slug: 'd', repo: 'x/d' } },
      {
        fullName: null,
        pushedAt: null,
        errors: [{ kind: 'http', message: 'Not Found', status: 404 }],
      },
    ),
  ]);

  const kinds = Object.fromEntries(digest.sources.map((source) => [source.slug, source.kind]));
  assert.deepEqual(kinds, { a: 'renamed', b: 'archived', c: 'stale', d: 'unavailable' });
  assert.match(digest.sources[0].detail, /已改名：配置 x\/a → 实际 x\/a2/);
  assert.match(digest.sources[3].detail, /http 404/);

  const text = renderDigest(digest);
  assert.match(text, /\| a \| renamed \|/);
  assert.match(text, /无法读取/);
});

test('human review lines survive regeneration', () => {
  const raw = [rawFile({}, { releases: [release()] })];
  const first = renderDigest(digestOf(raw));
  const edited = first.replace('- 处置：', '- 处置：\n- → change radar-followup');

  const prior = parsePriorDigest(edited);
  assert.equal(prior.length, 1);
  assert.deepEqual(prior[0].marks, ['change radar-followup']);

  const regenerated = renderDigest(digestOf(raw, '2026-12', { prior }), prior);
  assert.match(regenerated, /- → change radar-followup/);
  assert.doesNotMatch(regenerated, /原文已变化/, 'an unchanged excerpt is not flagged');
});

test('a changed excerpt keeps the old decision and says so', () => {
  const before = [rawFile({}, { releases: [release({ body: 'fix: old wording for tun' })] })];
  const first = renderDigest(digestOf(before));
  const prior = parsePriorDigest(first.replace('- 处置：', '- 处置：\n- → rejected: not our problem'));

  const after = [rawFile({}, { releases: [release({ body: 'fix: rewrote the tun route rules' })] })];
  const digest = digestOf(after, '2026-12', { prior });
  const text = renderDigest(digest, prior);

  assert.equal(digest.entries[0].changed, true);
  assert.match(text, /原文已变化，原处置保留/);
  assert.match(text, /- → rejected: not our problem/);
});

test('an item already expanded last month is only referenced, under the same id', () => {
  const november = digestOf(
    [rawFile({}, { releases: [release({ publishedAt: '2026-11-11T07:01:35Z' })] })],
    '2026-11',
  );
  // Same tag and title, republished in December: the content hash is month-free,
  // so December recognises it instead of expanding the whole body again.
  const raw = [rawFile({}, { releases: [release({ publishedAt: '2026-12-11T07:01:35Z' })] })];
  const carried = november.entries.map((entry) => ({
    hash: entry.id.slice(-6),
    month: '2026-11',
    id: entry.id,
  }));

  const december = digestOf(raw, '2026-12', { carried });
  assert.equal(december.entries.length, 1);
  assert.equal(december.entries[0].carriedFrom, november.entries[0].id);
  assert.equal(
    december.entries[0].id,
    november.entries[0].id,
    'a cross-month repeat is the same entry, not a second entry with a second id',
  );

  const text = renderDigest(december);
  assert.match(text, /承接：R-2026-11-/);
  assert.doesNotMatch(text, /R-2026-12-/, 'no second id may be minted for a carried item');
  assert.doesNotMatch(text, /- 链接：/, 'a carried item does not repeat the full body');
});
