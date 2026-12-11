/**
 * Final dependency and implementation-boundary audit (task 8.2).
 *
 * The redesign must not introduce a second production action or focus system,
 * a page that talks to the controller directly, a periodic probe or automatic
 * node selection, or a runtime dependency on @inkjs/ui.
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const SRC = `${HERE}../src/`;
const pkg = JSON.parse(readFileSync(`${HERE}../package.json`, 'utf8'));

function read(path) {
  return readFileSync(`${SRC}${path}`, 'utf8');
}

function filesUnder(dir) {
  const out = [];
  for (const entry of readdirSync(`${SRC}${dir}`, { withFileTypes: true })) {
    const path = `${dir}${entry.name}`;
    if (entry.isDirectory()) out.push(...filesUnder(`${path}/`));
    else if (entry.name.endsWith('.ts')) out.push(path);
  }
  return out;
}

test('runtime dependencies stay minimal and framework-native', () => {
  assert.equal(pkg.dependencies['@inkjs/ui'], undefined, 'no @inkjs/ui runtime dependency');
  assert.equal(pkg.dependencies['ink-testing-library'], undefined);
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), [
    'ink',
    'react',
    'smol-toml',
    'yaml',
  ]);
  for (const name of Object.keys(pkg.devDependencies ?? {})) {
    assert.doesNotMatch(name, /testing-library|inkjs/, name);
  }
});

test('there is one production action and focus system', () => {
  const app = read('tui/app/app.ts');
  const legacy = read('tui/v2/run.ts');
  assert.match(app, /new ActionRegistry\(/);
  assert.match(app, /new FocusController\(/);
  // The legacy shell keeps its own registry for the migration reference, but no
  // production module imports it.
  assert.match(legacy, /new ActionRegistry\(/);
  for (const file of ['cli/run.ts', 'tui/app/run.ts', 'tui/app/app.ts']) {
    assert.doesNotMatch(read(file), /from '\.\.?\/v2\/run\.js'/, `${file} imports the legacy shell`);
  }
  assert.doesNotMatch(read('cli/run.ts'), /runV2Tui/);
  assert.match(read('cli/run.ts'), /runAppTui/);
});

test('design pages never import a controller, daemon or state writer', () => {
  for (const file of filesUnder('tui/design/pages/')) {
    const source = read(file);
    for (const forbidden of [
      /from '.*\/ipc\//,
      /from '.*\/daemon\//,
      /from '.*\/application\/(publish|profiles|refresh|activation)/,
      /from '.*\/config\/(state|instance|atomic)/,
      /ControllerClient/,
      /writeFileSync/,
      /\.request\(/,
    ]) {
      assert.doesNotMatch(source, forbidden, `${file}: ${String(forbidden)}`);
    }
  }
});

test('no periodic probe and no automatic node selection', () => {
  const app = read('tui/app/app.ts');
  const visits = read('tui/app/visits.ts');
  assert.doesNotMatch(visits, /setInterval|setTimeout/, 'the visit controller schedules nothing');
  const intervals = [...app.matchAll(/setInterval\(/g)];
  assert.equal(
    intervals.length,
    5,
    'five intervals only: profile override status, accepted proxy-test status, log follow, overview sample, and connections refresh',
  );
  // The third one samples the daemon's own status while the overview is open.
  // It must not probe a node and must not measure the public egress.
  const sampleIndex = app.indexOf('setInterval(() => {\n      void sample();');
  assert.notEqual(sampleIndex, -1, 'the overview sampler is missing');
  const sampleBlock = app.slice(Math.max(0, sampleIndex - 900), sampleIndex + 400);
  assert.match(sampleBlock, /route !== 'overview'/);
  assert.match(sampleBlock, /props\.sampleIntervalMs \?\? OVERVIEW_SAMPLE_MS/);
  assert.match(sampleBlock, /await loadStatus\(\)/);
  assert.doesNotMatch(sampleBlock, /nodes\.|visit\.|\/v1\/app\/ip|\/proxies\//);
  // The connections refresh reads the same local list and stops with the page.
  const refreshIndex = app.indexOf('setInterval(() => {\n      void refresh();');
  assert.notEqual(refreshIndex, -1, 'the connections refresh is missing');
  const refreshBlock = app.slice(Math.max(0, refreshIndex - 1200), refreshIndex + 400);
  assert.match(refreshBlock, /route !== 'connections'/);
  assert.match(refreshBlock, /props\.connectionsIntervalMs \?\? CONNECTIONS_REFRESH_MS/);
  assert.match(refreshBlock, /readConnections\(\)/);
  assert.doesNotMatch(refreshBlock, /nodes\.select|\/v1\/app\/ip|visit\./);
  assert.match(app, /setInterval\(\(\) => \{\s*void visit\.poll\(\);/);
  // The log page says `following`, so it follows — and only while open and not
  // paused. Five seconds is the spec's cadence, not a tighter poll.
  assert.match(
    app,
    /setInterval\(\(\) => \{\s*void read\(\);\s*\}, props\.logsIntervalMs \?\? LOGS_FOLLOW_MS\);/,
  );
  const follow = app.slice(app.indexOf('const read = async (): Promise<void> => {'));
  assert.match(
    follow.slice(0, 500),
    /\[logsPaused, props\.logsIntervalMs, reloadLogs, route\]/,
    'the follow timer stops when the page closes or is paused',
  );
  const selects = [...app.matchAll(/nodes\.select\(\)/g)];
  assert.equal(selects.length, 1, 'selection exists only as the explicit user action');
  // The one selection call lives in the select-node handler.
  const selectIndex = app.indexOf('nodes.select()');
  const handlerIndex = app.indexOf("'proxies.select-node': async");
  assert.equal(handlerIndex >= 0 && selectIndex > handlerIndex, true);
  assert.doesNotMatch(read('tui/app/visits.ts'), /select\(|\/select/);
});

test('the model layer performs no requests', () => {
  const models = read('tui/app/models.ts');
  assert.doesNotMatch(models, /\.request\(|fetch\(|client\./);
});

test('the production module keeps no long-term dual UI marker', () => {
  const doc = readFileSync(`${HERE}../../../docs/UI-CONVENTIONS.md`, 'utf8');
  assert.match(doc, /Migrated pages/);
  const cli = read('cli/run.ts');
  // One interactive entry only: the daemon-backed app shell.
  assert.equal([...cli.matchAll(/runAppTui\(\{/g)].length >= 1, true);
  assert.doesNotMatch(cli, /runV2Tui|V2App/);
  // The retired direct path is gone rather than hidden behind a branch: the
  // dispatcher must not be able to initialise a config root at all.
  assert.doesNotMatch(cli, /runTui\(|initializeConfig|loadConfigFile|resolveConfigDir|managedInstanceRoot/);
  assert.match(cli, /runV2\(/);
});
