/**
 * The optional model layer (tasks 5.1 - 5.2).
 *
 * Three properties the month depends on:
 *   - unconfigured is the normal state: off, never an error, entry count untouched;
 *   - configured means explanations are attached to the existing entries;
 *   - whatever the model writes still has to pass the citation scrub, so an
 *     invented link costs the sentence and not the fact.
 *
 * The assembly case is driven against a loopback server on purpose: an
 * optional feature whose real wiring is never exercised is the exact failure
 * documented first in docs/PITFALLS.md.
 */

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';

import {
  buildCorpus,
  buildDigest,
  createLlmAssembly,
  explainEntries,
  llmConfigFromEnv,
  renderDigest,
  withExplanations,
} from '../dist/index.js';

const URL_KNOWN = 'https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.34';
const URL_FAKE = 'https://github.com/MetaCubeX/mihomo/releases/tag/v9.9.9';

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
          body: 'fix: auto route rules for tun',
          prerelease: false,
        },
      ],
      commits: [],
      errors: [],
    },
  ];
}

const CONFIGURED_ENV = {
  RADAR_LLM: '1',
  RADAR_LLM_BASE_URL: 'https://llm.invalid/v1',
  RADAR_LLM_API_KEY: 'sk-test',
  RADAR_LLM_MODEL: 'some-model',
};

function fakeFetch(payload) {
  return async (url, init) => {
    fakeFetch.last = { url, init };
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content: payload } }] }),
    };
  };
}

/** The assembler flow: digest -> model -> scrub -> render. */
async function assemble(env, fetchImpl) {
  const { config, deps } = env === null
    ? { config: null, deps: { fetch: fetchImpl } }
    : fetchImpl === undefined
      ? createLlmAssembly(env)
      : { config: llmConfigFromEnv(env), deps: { fetch: fetchImpl, timeoutMs: 5000 } };
  const files = raw();
  const digest = buildDigest({ month: '2026-12', generatedAt: '2026-12-01T03:00:00.000Z', raw: files });
  const outcome = await explainEntries(config, digest.entries, deps);
  const explained = withExplanations(digest.entries, outcome.explanations, buildCorpus(files));
  return {
    digest,
    outcome,
    dropped: explained.dropped,
    rendered: renderDigest({
      ...digest,
      entries: explained.entries,
      stats: {
        ...digest.stats,
        llm: outcome.llm,
        droppedExplanations: explained.dropped.length,
      },
    }),
  };
}

test('unconfigured means off: no throw, no entry count change, honest label', async () => {
  assert.equal(llmConfigFromEnv({}), null);
  assert.equal(llmConfigFromEnv({ ...CONFIGURED_ENV, RADAR_LLM: '0' }), null);
  const partial = { RADAR_LLM: '1', RADAR_LLM_BASE_URL: 'https://x', RADAR_LLM_MODEL: 'm' };
  assert.equal(llmConfigFromEnv(partial), null);

  const before = buildDigest({ month: '2026-12', generatedAt: '2026-12-01T03:00:00.000Z', raw: raw() });
  const { outcome, digest, rendered } = await assemble({}, undefined);
  assert.equal(outcome.llm, 'off');
  assert.equal(outcome.explanations.size, 0);
  assert.equal(digest.entries.length, before.entries.length);
  assert.match(rendered, /解释性摘要：未生成（未配置模型/);
});

test('a configured fake server attaches explanations to the month', async () => {
  const id = buildDigest({ month: '2026-12', generatedAt: '2026-12-01T03:00:00.000Z', raw: raw() }).entries[0].id;
  const fetchImpl = fakeFetch(
    JSON.stringify({ [id]: `原文 "fix: auto route rules for tun" 说明 TUN 路由规则会变化（${URL_KNOWN}）` }),
  );

  const { outcome, rendered } = await assemble(CONFIGURED_ENV, fetchImpl);
  assert.equal(outcome.llm, 'used');
  assert.match(rendered, /- 解释：/);
  assert.match(rendered, /解释性摘要：已生成/);

  const sent = JSON.parse(fakeFetch.last.init.body);
  assert.equal(sent.model, 'some-model');
  assert.match(fakeFetch.last.init.headers.authorization, /^Bearer sk-test$/);
  assert.ok(sent.messages.at(-1).content.includes(id));
});

test('a fabricated link in an explanation is dropped by the citation scrub', async () => {
  const entry = buildDigest({ month: '2026-12', generatedAt: '2026-12-01T03:00:00.000Z', raw: raw() }).entries[0];
  const fetchImpl = fakeFetch(JSON.stringify({ [entry.id]: `参见 ${URL_FAKE} 的破坏性变更` }));

  const { outcome, dropped, rendered } = await assemble(CONFIGURED_ENV, fetchImpl);
  assert.equal(outcome.llm, 'used');
  assert.deepEqual(dropped, [{ id: entry.id, reason: 'uncollected_link' }]);
  assert.doesNotMatch(rendered, /- 解释：/);
  assert.ok(!rendered.includes(URL_FAKE));
  assert.ok(rendered.includes(entry.excerpt));
});

test('an explanation with a real link but an unsupported claim is dropped, the raw text stays', async () => {
  const entry = buildDigest({ month: '2026-12', generatedAt: '2026-12-01T03:00:00.000Z', raw: raw() }).entries[0];
  // The link is collected, but the sentence asserts a version the record never
  // mentions and quotes nothing from it.
  const fetchImpl = fakeFetch(JSON.stringify({ [entry.id]: `该版本 v9.9.9 破坏了本机路由（${URL_KNOWN}）` }));

  const { outcome, dropped, rendered } = await assemble(CONFIGURED_ENV, fetchImpl);
  assert.equal(outcome.llm, 'used');
  assert.deepEqual(dropped, [{ id: entry.id, reason: 'ungrounded_fact' }]);
  assert.doesNotMatch(rendered, /- 解释：/);
  assert.ok(rendered.includes(entry.excerpt), 'the entry keeps its collected excerpt');
  assert.match(rendered, /另有 1 条模型解释未通过原文校验被丢弃/);
});

test('an explanation that quotes nothing from the record is dropped', async () => {
  const entry = buildDigest({ month: '2026-12', generatedAt: '2026-12-01T03:00:00.000Z', raw: raw() }).entries[0];
  const fetchImpl = fakeFetch(JSON.stringify({ [entry.id]: '这会改变我们管理实例的方式' }));

  const { dropped, rendered } = await assemble(CONFIGURED_ENV, fetchImpl);
  assert.deepEqual(dropped, [{ id: entry.id, reason: 'no_verbatim_quote' }]);
  assert.doesNotMatch(rendered, /- 解释：/);
  assert.ok(rendered.includes(entry.excerpt));
});

test('a failing model call degrades to unavailable and still renders the month', async () => {
  const failing = async () => {
    throw new Error('connection reset');
  };
  const { outcome, rendered } = await assemble(CONFIGURED_ENV, failing);
  assert.equal(outcome.llm, 'unavailable');
  assert.match(rendered, /解释性摘要：未生成（已配置模型但调用失败）/);
  assert.match(rendered, /R-2026-12-/);
});

test('production assembly reads the env and really performs the request', async () => {
  const seen = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const asked = JSON.parse(JSON.parse(body).messages.at(-1).content)[0].id;
      seen.push({ url: req.url, auth: req.headers.authorization, body });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify({ [asked]: '真实装配' }) } }] }),
      );
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    const env = { ...CONFIGURED_ENV, RADAR_LLM_BASE_URL: `http://127.0.0.1:${address.port}/v1` };
    const { config, deps } = createLlmAssembly(env);
    assert.notEqual(config, null);

    const entry = buildDigest({ month: '2026-12', generatedAt: '2026-12-01T03:00:00.000Z', raw: raw() }).entries[0];
    const outcome = await explainEntries(config, [entry], deps);
    assert.equal(outcome.llm, 'used');
    assert.equal(outcome.explanations.get(entry.id), '真实装配');
    assert.equal(seen.length, 1);
    assert.ok(seen[0].url.startsWith('/v1/'));
    assert.equal(seen[0].auth, 'Bearer sk-test');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
