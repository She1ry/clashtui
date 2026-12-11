/**
 * Workflow shape tests (tasks 7.1 - 7.4), parsed as YAML rather than grepped.
 *
 * What must hold for the radar to be safe alongside CI:
 *   - only schedule and manual dispatch can start it (no pull_request / push,
 *     so forks never reach the collection or model paths);
 *   - exactly one permission: contents: write;
 *   - digest consumes collect's artifact and never collects again;
 *   - the commit is guarded to docs/radar and skipped when nothing changed;
 *   - ci.yml / release.yml neither reference the radar nor share its PR/push
 *     trigger surface. (A shared `workflow_dispatch` name is per-file and
 *     cannot couple the workflows; the absence of any cross reference is what
 *     the spec's "radar failure never blocks releases" actually depends on.)
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import YAML from 'yaml';

const wf = async (name) =>
  YAML.parse(await readFile(new URL(`../../../.github/workflows/${name}`, import.meta.url), 'utf8'));

const triggersOf = (doc) => doc.on ?? doc.true;

let radar;
let ci;
let release;

test('setup: workflows parse as YAML', async () => {
  radar = await wf('radar.yml');
  ci = await wf('ci.yml');
  release = await wf('release.yml');
});

test('radar triggers are schedule + workflow_dispatch only', () => {
  const triggers = triggersOf(radar);
  assert.deepEqual(Object.keys(triggers).sort(), ['schedule', 'workflow_dispatch']);
  assert.equal(triggers.schedule[0].cron, '0 3 1 * *');
});

test('radar permissions are contents: write and nothing else', () => {
  assert.deepEqual(radar.permissions, { contents: 'write' });
});

test('digest depends on collect artifact instead of re-fetching', () => {
  const digest = radar.jobs.digest;
  assert.deepEqual(digest.needs, 'collect');

  const download = digest.steps.find((s) => String(s.uses ?? '').startsWith('actions/download-artifact'));
  const upload = radar.jobs.collect.steps.find((s) => String(s.uses ?? '').startsWith('actions/upload-artifact'));
  assert.ok(download && upload);
  assert.match(upload.with.name, /^radar-raw-\$\{\{ steps\.month\.outputs\.value \}\}$/);
  assert.match(download.with.name, /^radar-raw-\$\{\{ needs\.collect\.outputs\.month \}\}$/);
  assert.equal(radar.jobs.collect.outputs.month, '${{ steps.month.outputs.value }}');

  const scripts = digest.steps.map((s) => String(s.run ?? '')).join('\n');
  assert.ok(!scripts.includes('collect.mjs'), 'digest must not collect again');
  assert.ok(!JSON.stringify(digest).includes('GITHUB_TOKEN'), 'digest must not hold a GitHub token');
  assert.ok(!JSON.stringify(digest.env ?? {}).includes('secrets.GITHUB_TOKEN'));
});

test('commit step guards paths, skips empty diffs, uses the fixed message', () => {
  const commit = radar.jobs.digest.steps.find((s) => String(s.name ?? '').startsWith('Commit'));
  assert.ok(commit);
  const script = commit.run;
  const guardAt = script.indexOf('commit-guard.mjs');
  const commitAt = script.indexOf('git -c user.name=');
  assert.ok(guardAt !== -1 && commitAt !== -1 && guardAt < commitAt, 'guard must run before commit');
  assert.match(script, /git status --porcelain -- docs\/radar/);
  assert.match(script, /exit 0\s*\n\s*fi/);
  assert.match(script, /commit -m "radar: \$MONTH ecosystem digest"/);
});

test('a manual run still writes the report to main and nowhere else', () => {
  const digest = radar.jobs.digest;
  const checkout = digest.steps.find((s) => String(s.uses ?? '').startsWith('actions/checkout'));
  assert.ok(checkout);
  assert.equal(checkout.with.ref, 'main', 'a dispatch from any branch must start from main');

  const commit = digest.steps.find((s) => String(s.name ?? '').startsWith('Commit'));
  assert.match(commit.run, /git push origin HEAD:main/);
  // The triggering ref is attacker-influenced on a manual run: it may never reach
  // a checkout ref or a push target.
  const text = JSON.stringify(radar);
  assert.ok(!text.includes('github.ref_name'), 'the triggering ref must not decide where the report lands');
  assert.ok(!text.includes('github.head_ref'));
});

test('ci.yml and release.yml never reference the radar', async () => {
  const ciText = await readFile(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const releaseText = await readFile(new URL('../../../.github/workflows/release.yml', import.meta.url), 'utf8');
  assert.ok(!ciText.includes('radar'), 'ci.yml must not mention radar');
  assert.ok(!releaseText.includes('radar'), 'release.yml must not mention radar');
});

test('workflow names are distinct and CI/release keep their own event surface', () => {
  assert.ok(new Set([radar.name, ci.name, release.name]).size === 3);
  const radarEvents = new Set(Object.keys(triggersOf(radar)));
  for (const doc of [ci, release]) {
    for (const event of Object.keys(triggersOf(doc))) {
      if (event === 'workflow_dispatch') continue;
      assert.ok(!radarEvents.has(event), `radar and ${doc.name} both trigger on ${event}`);
    }
  }
});
