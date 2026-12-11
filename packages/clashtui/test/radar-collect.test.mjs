/**
 * Collection stage behaviour (tasks 2.1 - 2.4).
 *
 * Every case here is a real GitHub answer the radar has to survive: a renamed
 * repository that still returns 200, a project whose releases lag its activity, a
 * 404/429 that must stay visible, and a hang that must become a timeout rather
 * than a stuck workflow.
 */

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  collectAll,
  collectSource,
  createCollectDeps,
  renderRawSource,
} from '../dist/index.js';

const NOW = new Date('2026-12-01T03:00:00.000Z');
const SINCE = '2026-11-01T00:00:00.000Z';

function spec(overrides = {}) {
  return {
    slug: 'mihomo',
    repo: 'MetaCubeX/mihomo',
    why: 'kernel contract',
    keywords: ['config'],
    watchPaths: [],
    quota: 3,
    staleAfterDays: 90,
    ...overrides,
  };
}

const META = {
  full_name: 'MetaCubeX/mihomo',
  archived: false,
  pushed_at: '2026-11-28T10:00:00Z',
};

const RELEASES = [
  {
    tag_name: 'v1.19.34',
    name: 'v1.19.34',
    published_at: '2026-11-11T07:01:35Z',
    html_url: 'https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.34',
    body: 'feat: add Snell version 6 support',
    prerelease: false,
  },
];

const COMMITS = [
  {
    sha: 'aaa111',
    html_url: 'https://github.com/MetaCubeX/mihomo/commit/aaa111',
    commit: { message: 'fix: tun auto route rules\n\nbody', committer: { date: '2026-11-20T00:00:00Z' } },
  },
  {
    sha: 'bbb222',
    html_url: 'https://github.com/MetaCubeX/mihomo/commit/bbb222',
    commit: { message: 'docs: update config example', committer: { date: '2026-11-21T00:00:00Z' } },
  },
];

/**
 * Route table keyed by URL suffix. Unlisted URLs answer 500 so a test that
 * forgot a route fails loudly instead of silently collecting nothing.
 */
function fakeFetch(routes, calls = []) {
  const fetchFn = async (url, init) => {
    calls.push({ url, headers: init.headers });
    const match = Object.entries(routes).find(([suffix]) => url.endsWith(suffix));
    if (match === undefined) {
      return { ok: false, status: 500, text: async () => `unrouted ${url}` };
    }
    const value = typeof match[1] === 'function' ? match[1]() : match[1];
    return { ok: true, status: 200, text: async () => JSON.stringify(value) };
  };
  return { fetchFn, calls };
}

function deps(fetchFn, overrides = {}) {
  return { fetch: fetchFn, token: null, now: () => NOW, timeoutMs: 1_000, ...overrides };
}

test('collects metadata, releases and watched commits into one file', async () => {
  const { fetchFn } = fakeFetch({
    '/repos/MetaCubeX/mihomo': META,
    '/releases?per_page=50': RELEASES,
    '/commits?path=docs%2F&since=2026-11-01T00%3A00%3A00.000Z&per_page=30': COMMITS,
  });

  const file = await collectSource(spec({ watchPaths: ['docs/'] }), deps(fetchFn), { since: SINCE });

  assert.equal(file.fullName, 'MetaCubeX/mihomo');
  assert.equal(file.renamed, false);
  assert.equal(file.archived, false);
  assert.equal(file.pushedAt, '2026-11-28T10:00:00Z');
  assert.equal(file.releases.length, 1);
  assert.equal(file.releases[0].tag, 'v1.19.34');
  assert.equal(file.commits.length, 2);
  assert.equal(file.commits[0].message, 'fix: tun auto route rules\n\nbody');
  assert.deepEqual(file.errors, []);
});

test('raw keeps the whole answer: no body or message is cut before the digest sees it', async () => {
  const longBody = `feat: config rework\n\n${'tun route detail\n'.repeat(2000)}`;
  const longMessage = `fix: config parser\n\n${'reviewed-by: someone\n'.repeat(2000)}`;
  const { fetchFn } = fakeFetch({
    '/repos/MetaCubeX/mihomo': META,
    '/releases?per_page=50': [{ ...RELEASES[0], body: longBody }],
    '/commits?path=docs%2F&since=2026-11-01T00%3A00%3A00.000Z&per_page=30': [
      {
        sha: 'ccc333',
        html_url: 'https://github.com/MetaCubeX/mihomo/commit/ccc333',
        commit: { message: longMessage, committer: { date: '2026-11-22T00:00:00Z' } },
      },
    ],
  });

  const file = await collectSource(spec({ watchPaths: ['docs/'] }), deps(fetchFn), { since: SINCE });

  assert.equal(file.releases[0].body, longBody, 'the release body is the evidence the digest reads back');
  assert.equal(file.commits[0].message, longMessage, 'a commit body is evidence too, not decoration');
});

test('a renamed repository is reported, not silently followed', async () => {
  const { fetchFn } = fakeFetch({
    '/repos/mihomo-party-org/mihomo-party': {
      full_name: 'mihomo-party-org/clash-party',
      archived: false,
      pushed_at: '2026-11-20T00:00:00Z',
    },
    '/releases?per_page=50': [],
  });

  const file = await collectSource(
    spec({ slug: 'clash-party', repo: 'mihomo-party-org/mihomo-party' }),
    deps(fetchFn),
    { since: SINCE },
  );

  assert.equal(file.renamed, true);
  assert.equal(file.fullName, 'mihomo-party-org/clash-party');
  assert.deepEqual(file.errors, []);
});

test('archived and stale are separate facts, both recorded', async () => {
  const { fetchFn } = fakeFetch({
    '/repos/juewuy/ShellCrash': {
      full_name: 'juewuy/ShellCrash',
      archived: true,
      pushed_at: '2026-02-15T11:33:00Z',
    },
    '/releases?per_page=50': [],
  });

  const file = await collectSource(
    spec({ slug: 'shellcrash', repo: 'juewuy/ShellCrash', staleAfterDays: 90 }),
    deps(fetchFn),
    { since: SINCE },
  );

  assert.equal(file.archived, true);
  assert.equal(file.stale, true, '289 days without a push is stale at 90 days');
  assert.equal(file.renamed, false);
});

test('a recent push is not stale even when releases are months old', async () => {
  const { fetchFn } = fakeFetch({
    '/repos/juewuy/ShellCrash': {
      full_name: 'juewuy/ShellCrash',
      archived: false,
      pushed_at: '2026-11-19T00:00:00Z',
    },
    '/releases?per_page=50': [],
  });

  const file = await collectSource(
    spec({ repo: 'juewuy/ShellCrash', staleAfterDays: 90 }),
    deps(fetchFn),
    { since: SINCE },
  );

  assert.equal(file.stale, false);
  assert.equal(file.releases.length, 0, 'no release is a fact, not a failure');
});

test('404 and 429 stay visible as errors instead of dropping the source', async () => {
  const routes = {
    '/repos/MetaCubeX/mihomo': { ok: false, status: 404, text: () => 'Not Found' },
    '/releases?per_page=50': { ok: false, status: 429, text: () => 'API rate limit exceeded' },
  };
  const fetchFn = async (url, init) => {
    const match = Object.entries(routes).find(([suffix]) => url.endsWith(suffix));
    if (match === undefined) return { ok: false, status: 500, text: async () => 'unrouted' };
    const entry = match[1];
    return { ok: entry.ok, status: entry.status, text: async () => entry.text() };
  };

  const file = await collectSource(spec(), deps(fetchFn), { since: SINCE });

  assert.equal(file.releases.length, 0);
  assert.equal(file.errors.length, 2);
  assert.equal(file.errors[0].kind, 'http');
  assert.equal(file.errors[0].status, 404);
  assert.equal(file.errors[1].kind, 'ratelimit');
  assert.equal(file.errors[1].status, 429);
  assert.equal(file.fullName, null);
});

test('a hanging request becomes a timeout, not a stuck run', async () => {
  const hanging = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
    });

  const file = await collectSource(spec(), deps(hanging, { timeoutMs: 5 }), { since: SINCE });

  assert.equal(file.errors.length, 2);
  for (const error of file.errors) assert.equal(error.kind, 'timeout');
});

test('the same commit reached through two watched paths is collected once', async () => {
  const { fetchFn } = fakeFetch({
    '/repos/MetaCubeX/mihomo': META,
    '/releases?per_page=50': [],
    '/commits?path=docs%2F&since=2026-11-01T00%3A00%3A00.000Z&per_page=30': COMMITS,
    '/commits?path=config%2F&since=2026-11-01T00%3A00%3A00.000Z&per_page=30': COMMITS,
  });

  const file = await collectSource(spec({ watchPaths: ['docs/', 'config/'] }), deps(fetchFn), {
    since: SINCE,
  });

  assert.equal(file.commits.length, 2);
});

test('watched paths are capped so one broad prefix cannot flood the feed', async () => {
  const { fetchFn, calls } = fakeFetch({
    '/repos/MetaCubeX/mihomo': META,
    '/releases?per_page=50': [],
  });

  await collectSource(
    spec({ watchPaths: ['a/', 'b/', 'c/', 'd/'] }),
    deps(fetchFn),
    { since: SINCE, maxWatchPaths: 2 },
  );

  const commitCalls = calls.filter((call) => call.url.includes('/commits'));
  assert.equal(commitCalls.length, 2);
});

test('collectAll writes one deterministic file per source', async () => {
  const { fetchFn } = fakeFetch({
    '/repos/MetaCubeX/mihomo': META,
    '/releases?per_page=50': RELEASES,
  });
  const outDir = await mkdtemp(join(tmpdir(), 'radar-collect-'));

  const files = await collectAll([spec()], deps(fetchFn), { since: SINCE, outDir });

  const written = JSON.parse(await readFile(join(outDir, 'raw', 'mihomo.json'), 'utf8'));
  assert.deepEqual(written, JSON.parse(renderRawSource(files[0])));
  assert.equal(written.spec.slug, 'mihomo');
});

test('production deps really perform a request instead of returning a stub', async () => {
  let hits = 0;
  const server = createServer((_request, response) => {
    hits += 1;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"ok":true}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const url = `http://127.0.0.1:${address.port}/probe`;

  try {
    const deps = createCollectDeps({});
    assert.equal(deps.token, null);
    const response = await deps.fetch(url, { headers: { accept: 'application/json' } });
    assert.equal(response.ok, true);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), '{"ok":true}');
    assert.equal(hits, 1, 'the adapter must reach the network, not short-circuit');

    assert.equal(createCollectDeps({ GITHUB_TOKEN: 't0ken' }).token, 't0ken');
    assert.equal(createCollectDeps({ GITHUB_TOKEN: '   ' }).token, null);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('a configured token reaches GitHub as a bearer header', async () => {
  const { fetchFn, calls } = fakeFetch({
    '/repos/MetaCubeX/mihomo': META,
    '/releases?per_page=50': RELEASES,
  });

  await collectSource(spec(), deps(fetchFn, { token: 't0ken' }), { since: SINCE });

  assert.ok(calls.length >= 1);
  for (const call of calls) assert.equal(call.headers.authorization, 'Bearer t0ken');
});
