/**
 * The release workflow's asset steps, executed offline (task 4.3 / spec:
 * guided-installation "Bootstrap installs the selected release package").
 *
 * These tests run the workflow's own shell and Python bodies rather than a
 * re-implementation, because the thing worth proving is that the file GitHub
 * Actions will execute produces four verified assets for stable and
 * prerelease tags — and
 * refuses a bootstrap script pinned to a different one.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { parse } from 'yaml';

const PACKAGE_DIR = dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
const REPO_ROOT = resolve(PACKAGE_DIR, '..', '..');
const WORKFLOW = readFileSync(join(REPO_ROOT, '.github/workflows/release.yml'), 'utf8');
const workflow = parse(WORKFLOW);
const PACKAGE_VERSION = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8')).version;
const TAG = `v${PACKAGE_VERSION}`;
const PRE_TAG = `${TAG}-alpha.1`;

const step = (job, name) => {
  const found = workflow.jobs[job].steps.find((entry) => entry.name === name);
  assert.ok(found, `the release workflow has no step named ${JSON.stringify(name)}`);
  return found;
};

/** A release workspace: the packed tarball, the pinned bootstrap, nothing else. */
function workspace(tag = TAG, pinnedTag = tag) {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-release-'));
  mkdirSync(join(root, 'node-artifacts'), { recursive: true });
  mkdirSync(join(root, 'bootstrap'), { recursive: true });
  mkdirSync(join(root, 'packages/clashtui'), { recursive: true });
  const packageVersion = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8')).version;
  writeFileSync(
    join(root, 'packages/clashtui/package.json'),
    JSON.stringify({ name: 'clashtui', version: packageVersion }),
  );
  writeFileSync(join(root, 'CHANGELOG.md'), `## [${packageVersion}] - Planned\n\n### Added\n\n- x\n`);
  writeFileSync(join(root, 'node-artifacts', 'clashtui-0.0.0.tgz'), 'tarball bytes');
  const bootstrap = readFileSync(join(REPO_ROOT, 'bootstrap/clashtui-bootstrap.sh'), 'utf8').replace(
    /^PINNED_TAG="[^"]*"/m,
    `PINNED_TAG="${pinnedTag}"`,
  );
  writeFileSync(join(root, 'bootstrap/clashtui-bootstrap.sh'), bootstrap);
  return root;
}

/** Run a workflow step body with the environment Actions would give it. */
/** Run a workflow step body with the environment Actions would give it. */
function runStep(root, body, env, program = '/bin/sh') {
  const script = join(root, 'step.sh');
  writeFileSync(script, body);
  const outputs = join(root, 'github_output');
  // Actions runs a `run:` block on Linux as `bash -e`, so a command that fails
  // must stop the step rather than be silently ignored.
  const argv = program === '/bin/sh' ? ['/bin/sh', '-e', script] : [program, script];
  return {
    result: spawnSync(argv[0], argv.slice(1), {
      encoding: 'utf8',
      cwd: root,
      env: { PATH: '/usr/bin:/bin', HOME: root, GITHUB_OUTPUT: outputs, ...env },
    }),
    outputs: existsSync(outputs) ? readFileSync(outputs, 'utf8') : '',
  };
}

test('the published bootstrap is pinned to the planned stable tag', () => {
  const bootstrap = readFileSync(join(REPO_ROOT, 'bootstrap/clashtui-bootstrap.sh'), 'utf8');
  assert.match(bootstrap, new RegExp(`^PINNED_TAG="${TAG.replace(/\./g, '\\.')}"$`, 'm'));
  // package.json carries the base version only, so both agree.
  assert.equal(TAG, `v${PACKAGE_VERSION}`);
});

test('the tag check reports stable and prerelease channels accurately', () => {
  const check = step('prepare', 'Check package version');
  assert.equal(check.shell, 'python');
  const root = workspace();
  const run = runStep(root, check.run, { RELEASE_TAG: TAG }, '/usr/bin/python3');
  assert.equal(run.result.status, 0, run.result.stderr);
  assert.match(run.outputs, /^prerelease=false$/m);

  const prereleaseRoot = workspace(PRE_TAG, PRE_TAG);
  const prerelease = runStep(prereleaseRoot, check.run, { RELEASE_TAG: PRE_TAG }, '/usr/bin/python3');
  assert.equal(prerelease.result.status, 0, prerelease.result.stderr);
  assert.match(prerelease.outputs, /^prerelease=true$/m);
});

test('the tag check refuses a mismatched or malformed tag', () => {
  const check = step('prepare', 'Check package version');
  const mismatch = workspace(TAG, TAG);
  writeFileSync(
    join(mismatch, 'packages/clashtui/package.json'),
    JSON.stringify({ name: 'clashtui', version: '0.9.9' }),
  );
  const wrong = runStep(mismatch, check.run, { RELEASE_TAG: TAG }, '/usr/bin/python3');
  assert.notEqual(wrong.result.status, 0, 'a package version that is not the tag passed');
  assert.match(`${wrong.result.stderr}${wrong.result.stdout}`, /does not match/);

  const wrongChangelog = workspace();
  writeFileSync(join(wrongChangelog, 'CHANGELOG.md'), '## [0.9.9] - Planned\n');
  const noEntry = runStep(wrongChangelog, check.run, { RELEASE_TAG: TAG }, '/usr/bin/python3');
  assert.notEqual(noEntry.result.status, 0, 'a missing changelog entry passed');
  assert.match(`${noEntry.result.stderr}${noEntry.result.stdout}`, /CHANGELOG\.md has no/);

  const wrongPin = workspace(TAG, 'v0.9.9');
  const noPin = runStep(wrongPin, check.run, { RELEASE_TAG: TAG }, '/usr/bin/python3');
  assert.notEqual(noPin.result.status, 0, 'a mismatched bootstrap pin passed');
  assert.match(`${noPin.result.stderr}${noPin.result.stdout}`, /PINNED_TAG does not match/);

  for (const bad of ['latest', '1.0.0', 'v3']) {
    const run = runStep(workspace(), check.run, { RELEASE_TAG: bad }, '/usr/bin/python3');
    assert.notEqual(run.result.status, 0, `${bad} should not be a release tag`);
    assert.match(`${run.result.stderr}${run.result.stdout}`, /Invalid release tag/);
  }
});

test('stable releases publish versioned assets and verified latest-stable aliases', () => {
  const prepare = step('publish', 'Prepare release assets');
  const root = workspace();
  const run = runStep(root, prepare.run, { RELEASE_TAG: TAG, RELEASE_PRERELEASE: 'false' });
  assert.equal(run.result.status, 0, run.result.stderr);

  const assets = [
    `clashtui-node-${TAG}.tgz`,
    `clashtui-bootstrap-${TAG}.sh`,
    'clashtui-node.tgz',
    'clashtui-bootstrap.sh',
  ];
  for (const asset of assets) {
    assert.ok(existsSync(join(root, asset)), `${asset} was not produced`);
    assert.ok(existsSync(join(root, `${asset}.sha256`)), `${asset}.sha256 was not produced`);
    const verify = spawnSync('/bin/sh', ['-c', 'cd "$1" && sha256sum -c "$2"', 'sh', root, `${asset}.sha256`], {
      encoding: 'utf8',
    });
    assert.equal(verify.status, 0, `${asset}: ${verify.stdout}${verify.stderr}`);
  }
  // The bootstrap stays executable and keeps its own pinned tag.
  assert.equal(readFileSync(join(root, `clashtui-bootstrap-${TAG}.sh`), 'utf8').includes(`PINNED_TAG="${TAG}"`), true);
  const mode = spawnSync('/bin/sh', ['-c', 'test -x "$1"', 'sh', join(root, `clashtui-bootstrap-${TAG}.sh`)]);
  assert.equal(mode.status, 0, 'the published bootstrap is not executable');
  assert.match(run.outputs, /^release_assets<<ASSETS_EOF$/m);
  for (const asset of [
    `clashtui-node-${TAG}.tgz`,
    `clashtui-node-${TAG}.tgz.sha256`,
    `clashtui-bootstrap-${TAG}.sh`,
    `clashtui-bootstrap-${TAG}.sh.sha256`,
    'clashtui-node.tgz',
    'clashtui-node.tgz.sha256',
    'clashtui-bootstrap.sh',
    'clashtui-bootstrap.sh.sha256',
  ]) assert.ok(run.outputs.includes(asset), `${asset} is not listed for upload`);
});

test('prereleases keep versioned assets and do not publish latest-stable aliases', () => {
  const prepare = step('publish', 'Prepare release assets');
  const root = workspace(PRE_TAG, PRE_TAG);
  const run = runStep(root, prepare.run, { RELEASE_TAG: PRE_TAG, RELEASE_PRERELEASE: 'true' });
  assert.equal(run.result.status, 0, run.result.stderr);
  for (const asset of ['clashtui-node.tgz', 'clashtui-bootstrap.sh']) {
    assert.equal(existsSync(join(root, asset)), false, `${asset} was attached to a prerelease`);
    assert.ok(!run.outputs.includes(asset), `${asset} was listed for prerelease upload`);
  }
  for (const asset of [`clashtui-node-${PRE_TAG}.tgz`, `clashtui-bootstrap-${PRE_TAG}.sh`]) {
    assert.ok(existsSync(join(root, asset)), `${asset} was not produced`);
  }
});

test('the asset step fails when the bootstrap is pinned to another tag', () => {
  const prepare = step('publish', 'Prepare release assets');
  const root = workspace(TAG, 'v0.9.9');
  const run = runStep(root, prepare.run, { RELEASE_TAG: TAG });
  assert.notEqual(run.result.status, 0, 'a bootstrap pinned elsewhere was published anyway');
  assert.equal(existsSync(join(root, `clashtui-bootstrap-${TAG}.sh.sha256`)), false);
});

test('every uploaded file is listed, and unmatched patterns fail the release', () => {
  const upload = step('publish', 'Upload release');
  assert.equal(upload.with.fail_on_unmatched_files, true);
  assert.equal(upload.with.files, '${{ steps.assets.outputs.release_assets }}');
  assert.equal(upload.with.prerelease, '${{ needs.prepare.outputs.prerelease == \'true\' }}');
  assert.equal(upload.with.tag_name, '${{ needs.prepare.outputs.tag }}');
});

test('the stable changelog heading the release body links to has a release date', () => {
  // The body generator resolves `## [<version>] ` into an anchor; a missing
  // heading silently degrades the release notes to a bare file link.
  const version = TAG.slice(1);
  const changelog = readFileSync(join(REPO_ROOT, 'CHANGELOG.md'), 'utf8');
  const heading = changelog.split('\n').find((line) => line.startsWith(`## [${version}] `));
  assert.ok(heading, `CHANGELOG.md has no ## [${version}] section`);
  assert.match(heading, /^## \[\d+\.\d+\.\d+\] - \d{4}-\d{2}-\d{2}$/);
  assert.match(changelog, /First stable Linux release/);
  assert.match(changelog, /does not import/i);
});

test('stable and prerelease release bodies use the correct channel and guidance', () => {
  const generate = step('publish', 'Generate release body');
  assert.equal(generate.shell, 'python');
  const root = workspace();
  const run = runStep(root, generate.run, {
    RELEASE_TAG: TAG,
    REPO: 'She1ry/clashtui',
    RELEASE_PRERELEASE: 'false',
  }, '/usr/bin/python3');
  assert.equal(run.result.status, 0, run.result.stderr);
  const body = readFileSync(join(root, 'release.txt'), 'utf8');

  for (const asset of [
    `clashtui-node-${TAG}.tgz`,
    `clashtui-node-${TAG}.tgz.sha256`,
    `clashtui-bootstrap-${TAG}.sh`,
    `clashtui-bootstrap-${TAG}.sh.sha256`,
    'clashtui-node.tgz',
    'clashtui-node.tgz.sha256',
    'clashtui-bootstrap.sh',
    'clashtui-bootstrap.sh.sha256',
  ]) {
    assert.ok(body.includes(asset), `the release body never mentions ${asset}`);
  }
  assert.match(body, /stable release/i);
  assert.match(body, /one-command latest-stable installer/i);
  assert.doesNotMatch(body, /preview/i);
  assert.match(body, /does not import retired direct-write configuration files/i);
  assert.match(body, /docs\/INSTALL-LINUX\.md/);
  assert.ok(body.includes(`CHANGELOG-${TAG}`));

  const prereleaseRoot = workspace(PRE_TAG, PRE_TAG);
  const prereleaseRun = runStep(prereleaseRoot, generate.run, {
    RELEASE_TAG: PRE_TAG,
    REPO: 'She1ry/clashtui',
    RELEASE_PRERELEASE: 'true',
  }, '/usr/bin/python3');
  assert.equal(prereleaseRun.result.status, 0, prereleaseRun.result.stderr);
  const prereleaseBody = readFileSync(join(prereleaseRoot, 'release.txt'), 'utf8');
  assert.ok(prereleaseBody.toLowerCase().includes(`prerelease (\`${PRE_TAG}\`)`.toLowerCase()));
  assert.doesNotMatch(prereleaseBody, /preview release/i);
  assert.doesNotMatch(prereleaseBody, /latest-stable aliases/i);
});

test('the bootstrap in the release workspace is the one the tests pass', () => {
  const root = workspace();
  const copy = join(root, 'bootstrap/clashtui-bootstrap.sh');
  const check = spawnSync('/bin/sh', [copy, '--help'], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /Usage: sh clashtui-bootstrap\.sh/);
  assert.match(check.stdout, /--dry-run/);
  // The published script must not be a stale copy of the repo file.
  const digest = (text) => createHash('sha256').update(text).digest('hex');
  assert.equal(
    digest(readFileSync(copy, 'utf8').replace(`PINNED_TAG="${TAG}"`, '')),
    digest(readFileSync(join(REPO_ROOT, 'bootstrap/clashtui-bootstrap.sh'), 'utf8').replace(`PINNED_TAG="${TAG}"`, '')),
  );
});
