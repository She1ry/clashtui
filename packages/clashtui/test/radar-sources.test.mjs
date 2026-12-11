/**
 * Source manifest invariants (task 1.2 / 1.3).
 *
 * The manifest is data, so the risks are data-shaped: a duplicate slug silently
 * overwrites `raw/<slug>.json`, an empty `why` loses the reason a source is
 * watched, and a bare path in `watchPaths` turns into a whole-repository commit
 * feed. Each of those is asserted here instead of being discovered in a report.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SOURCES } from '../dist/index.js';

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

test('every source is uniquely identified', () => {
  const slugs = SOURCES.map((source) => source.slug);
  const repos = SOURCES.map((source) => source.repo.toLowerCase());
  assert.equal(new Set(slugs).size, slugs.length, 'slugs must be unique');
  assert.equal(new Set(repos).size, repos.length, 'repositories must be unique');
  for (const slug of slugs) assert.match(slug, SLUG);
  for (const repo of SOURCES.map((source) => source.repo)) assert.match(repo, REPO);
});

test('every source states why it is watched', () => {
  for (const source of SOURCES) {
    assert.ok(
      source.why.trim().length >= 10,
      `${source.slug}: why must say something checkable, not just "useful"`,
    );
  }
});

test('quotas and staleness thresholds are positive integers', () => {
  for (const source of SOURCES) {
    assert.ok(Number.isInteger(source.quota) && source.quota > 0, `${source.slug}: quota`);
    assert.ok(
      Number.isInteger(source.staleAfterDays) && source.staleAfterDays > 0,
      `${source.slug}: staleAfterDays`,
    );
  }
});

test('keywords are lower-case and unique per source', () => {
  for (const source of SOURCES) {
    assert.ok(source.keywords.length > 0, `${source.slug}: keywords must not be empty`);
    for (const keyword of source.keywords) {
      assert.equal(keyword, keyword.toLowerCase(), `${source.slug}: ${keyword} is not lower-case`);
    }
    assert.equal(
      new Set(source.keywords).size,
      source.keywords.length,
      `${source.slug}: duplicate keyword`,
    );
  }
});

test('watch paths are repository-relative prefixes', () => {
  for (const source of SOURCES) {
    for (const path of source.watchPaths) {
      assert.ok(!path.startsWith('/'), `${source.slug}: ${path} must not be absolute`);
      assert.ok(!path.split('/').includes('..'), `${source.slug}: ${path} must stay inside`);
      assert.ok(path.endsWith('/'), `${source.slug}: ${path} must be a directory prefix`);
    }
  }
});

test('the ecosystem list keeps the sources that own a contract we consume', () => {
  const slugs = new Set(SOURCES.map((source) => source.slug));
  for (const required of ['mihomo', 'clash-verge-rev', 'shellcrash', 'metacubexd']) {
    assert.ok(slugs.has(required), `missing required source: ${required}`);
  }
  assert.ok(SOURCES.length >= 8, `expected at least 8 sources, found ${SOURCES.length}`);
});

test('non-ecosystem entries stay out of the list', () => {
  // Libraries and unrelated tools belong to dependency automation, not to a
  // monthly behaviour digest: watching them would only add noise.
  const forbidden = /topophany|lazygit|ink-ui|virtual-list/i;
  for (const source of SOURCES) {
    assert.ok(!forbidden.test(source.repo), `${source.repo} is not an ecosystem source`);
  }
});
