/**
 * The subscription form (`optimize-tui-daily-experience`, task 3.4).
 *
 * `a` opens a two-field form (name, URL) that reuses the daemon's profile
 * import. The rules this test pins:
 *
 * - nothing is submitted until the operator completes the form and presses
 *   Enter on the last field;
 * - a failed import keeps both values on screen and reports the reason without
 *   echoing the URL or its credentials;
 * - a successful import only *adds* — no `use`, no switch — and the feedback
 *   names the profile, not the link;
 * - using the new profile afterwards still goes through the activation plan, so
 *   nothing is activated implicitly.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as React from 'react';

import { ProductionApp } from '../dist/index.js';
import { fixedIpcClient, renderInteractive } from './fixtures/tui-fixture.mjs';

const NOW = '2026-11-30T12:00:00.000Z';
const PROFILE = 'prof_111111111111111111111111';
const GEN = 'gen_aaaaaaaaaaaaaaaaaaaaaaaa';
const NEW_PROFILE = 'prof_333333333333333333333333';
const NEW_GEN = 'gen_cccccccccccccccccccccccc';
const SECRET_URL = 'https://user:pass@example.com/sub?token=secret-value';

function backend(options = {}) {
  let added = null;
  // The daemon's own status is the source of truth for the profile list, so an
  // import has to show up there too — otherwise the fake is not simulating the
  // daemon, just a happy path.
  const status = {
    instance: {
        instanceId: 'inst_0123456789abcdef01234567',
        backend: 'systemd',
        services: { manager: 'clashtui-manager', core: 'clashtui-core' },
      endpoints: { controller: '127.0.0.1:9090', mixedPort: 7890 },
    },
    state: { revision: 4, activeProfileId: PROFILE, activeGenerationId: GEN, updatedAt: NOW },
    profiles: [{ profileId: PROFILE, name: 'alpha', apply: 'applied', savedGenerationId: GEN }],
    daemon: { pendingOperations: 0, runningOperations: 0 },
    recovery: { blocked: false, reason: null },
  };
  return fixedIpcClient({
    status,
    errors: options.errors ?? {},
    routes: {
      'GET /v1/app/mode': { mode: 'rule' },
      'GET /v1/app/connections': { connections: [] },
      'GET /v1/app/profiles': () =>
        added === null
          ? [{ profileId: PROFILE, name: 'alpha' }]
          : [{ profileId: PROFILE, name: 'alpha' }, added],
      [`GET /v1/app/profiles/${PROFILE}`]: {
        profileId: PROFILE,
        name: 'alpha',
        sourceKind: 'url',
        sourceRevision: 4,
        saved: { generationId: GEN },
        active: 'applied',
        overrideKind: 'plain',
        schedule: { enabled: false },
        metadata: {},
      },
      [`GET /v1/app/profiles/${NEW_PROFILE}`]: {
        profileId: NEW_PROFILE,
        name: 'tokyo',
        sourceKind: 'url',
        sourceRevision: 5,
        saved: { generationId: NEW_GEN },
        active: 'saved',
        overrideKind: 'plain',
        schedule: { enabled: false },
        metadata: {},
      },
      [`GET /v1/app/profiles/${PROFILE}/activation-plan`]: {
        effect: 'reload',
        reasons: [],
        impacts: [],
        coreState: 'running',
        current: { mode: 'rule', mixedPort: 7890, tun: false },
        targetGenerationId: GEN,
        expectedRevision: 4,
      },
      [`GET /v1/app/profiles/${NEW_PROFILE}/activation-plan`]: {
        // A restart-tier plan is what requires the confirmation.
        effect: 'restart',
        reasons: [{ code: 'tun_changed', message: 'TUN settings changed' }],
        impacts: ['TUN would be enabled'],
        coreState: 'running',
        current: { mode: 'rule', mixedPort: 7890, tun: false },
        targetGenerationId: NEW_GEN,
        expectedRevision: 5,
      },
      'GET /v1/app/proxies': { proxies: { PROXY: { type: 'Selector', now: 'A', all: ['A'] } } },
      'GET /v1/operations?limit=100': { operations: [] },
      'POST /v1/app/profiles': (body) => {
        added = { profileId: NEW_PROFILE, name: body.name };
        status.profiles.push({
          profileId: NEW_PROFILE,
          name: body.name,
          apply: 'saved',
          savedGenerationId: NEW_GEN,
        });
        status.state.revision = 5;
        return {
          profileId: NEW_PROFILE,
          generationId: NEW_GEN,
          revision: 5,
          state: 'succeeded',
        };
      },
      [`POST /v1/app/profiles/${NEW_PROFILE}/use`]: { outcome: 'applied_confirmed' },
    },
  });
}

async function withProfiles(fn, options = {}) {
  const client = backend(options);
  const ui = await renderInteractive(
    React.createElement(ProductionApp, {
      client,
      capabilities: ['profiles.v1'],
      now: () => new Date(NOW),
    }),
    100,
    30,
  );
  try {
    await ui.send('3', 350);
    return await fn(ui, client);
  } finally {
    ui.close();
  }
}

const imports = (client) =>
  client.calls.filter(
    (call) => call.method === 'POST' && call.path === '/v1/app/profiles',
  );
const uses = (client) =>
  client.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/use'));

async function fill(ui, name, url) {
  await ui.send('a', 300);
  if (name !== '') await ui.send(name, 200);
  await ui.send('\t', 150);
  if (url !== '') await ui.send(url, 250);
}

test('the form submits once, on Enter in the last field, and names the profile', async () => {
  await withProfiles(async (ui, client) => {
    await ui.send('a', 300);
    assert.match(ui.frame(), /添加订阅/);
    assert.match(ui.frame(), /名称/);
    assert.match(ui.frame(), /订阅 URL/);
    assert.deepEqual(imports(client), [], 'opening the form must not submit');

    await ui.send('tokyo', 200);
    await ui.send('\t', 150);
    await ui.send(SECRET_URL, 300);
    assert.deepEqual(imports(client), [], 'typing must not submit');

    await ui.send('\r', 500);
    const sent = imports(client);
    assert.equal(sent.length, 1, JSON.stringify(client.calls.map((call) => call.path)));
    assert.deepEqual(sent[0].body, { name: 'tokyo', url: SECRET_URL });

    const frame = ui.frame();
    assert.match(frame, /ok: 已添加配置 tokyo（未切换）/);
    assert.doesNotMatch(frame, /example\.com/, 'the URL must not be echoed');
    assert.doesNotMatch(frame, /secret-value/, 'credentials must not be echoed');
    assert.deepEqual(uses(client), [], 'adding a profile must not switch to it');
    // The list was reloaded and now carries the new profile.
    assert.match(ui.frame(), /tokyo/);
  });
});

test('Enter on the name field moves on instead of submitting', async () => {
  await withProfiles(async (ui, client) => {
    await ui.send('a', 300);
    await ui.send('tokyo', 200);
    await ui.send('\r', 250);
    assert.deepEqual(imports(client), []);
    assert.match(ui.frame(), /订阅 URL/, 'the form is still open');
  });
});

test('a failed import keeps both values and never echoes the link', async () => {
  await withProfiles(
    async (ui, client) => {
      await fill(ui, 'tokyo', SECRET_URL);
      await ui.send('\r', 500);
      assert.equal(imports(client).length, 1);
      const frame = ui.frame();
      assert.match(frame, /添加订阅/, 'the form stays open');
      assert.match(frame, /tokyo/, 'the name is kept');
      assert.match(frame, /<url>|<credentials>/, 'the reason is redacted');
      // The input field keeps the operator's own text (they have to be able to
      // fix it); the *feedback* line is what must never repeat it.
      const feedbackRow = ui.lines().at(-1) ?? '';
      assert.doesNotMatch(feedbackRow, /user:pass/, 'credentials leaked into feedback');
      assert.doesNotMatch(feedbackRow, /secret-value/, 'the URL leaked into feedback');
      assert.doesNotMatch(frame, /已添加配置/);
      // `TextField` draws the label and the value on separate lines.
      const labelAt = ui.lines().findIndex((line) => line.includes('订阅 URL'));
      const valueRow = ui.lines()[labelAt + 1] ?? '';
      assert.match(valueRow, /token=secret/, `the field keeps its value: ${valueRow}`);
    },
    {
      errors: {
        'POST /v1/app/profiles': new Error(
          `fetch failed for ${SECRET_URL}: 502`,
        ),
      },
    },
  );
});

test('validation refuses empty, duplicate and non-http values without a request', async () => {
  await withProfiles(async (ui, client) => {
    // Empty name: Enter on the URL field reports the name first.
    await fill(ui, '', 'https://example.com/sub');
    await ui.send('\r', 350);
    assert.deepEqual(imports(client), []);
    assert.match(ui.frame(), /名称不能为空/);

    // Duplicate name.
    await ui.send('\u001b', 200);
    await fill(ui, 'alpha', 'https://example.com/sub');
    await ui.send('\r', 350);
    assert.deepEqual(imports(client), []);
    assert.match(ui.frame(), /已存在同名配置：alpha/);

    // Scheme that is not http(s).
    await ui.send('\u001b', 200);
    await fill(ui, 'tokyo', 'ftp://example.com/sub');
    await ui.send('\r', 350);
    assert.deepEqual(imports(client), []);
    assert.match(ui.frame(), /只支持 http\(s\) 订阅链接/);
  });
});

test('using the added profile still goes through the activation plan', async () => {
  await withProfiles(async (ui, client) => {
    await fill(ui, 'tokyo', 'https://example.com/sub');
    await ui.send('\r', 500);
    assert.match(ui.frame(), /ok: 已添加配置 tokyo/);

    // Move to the new row and ask to use it: the plan gates the switch.
    await ui.send('j', 250);
    await ui.send('u', 450);
    const planned = client.calls.filter(
      (call) => call.method === 'GET' && call.path === `/v1/app/profiles/${NEW_PROFILE}/activation-plan`,
    );
    assert.equal(planned.length, 1, 'the switch asked for its plan');
    assert.deepEqual(uses(client), [], 'nothing was activated before confirmation');
    assert.match(ui.frame(), /TUN would be enabled/);
  });
});
