/**
 * The documentation is a user interface (task 3.3: "verify documented commands
 * match the built release assets").
 *
 * Every `clashtui …` line in the install/README/release docs is run through the
 * real argument parser, so a doc that advertises a retired verb, a renamed
 * option or an invented subcommand fails here instead of in a user's terminal.
 * The release assets named in the docs are checked against the names the release
 * workflow actually produces.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { parse } from '../dist/index.js';

const PACKAGE_DIR = dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
const REPO = resolve(PACKAGE_DIR, '..', '..');
const DOC_FILES = [
  'README.md',
  'README_ZH.md',
  'packages/clashtui/README.md',
  'docs/INSTALL-LINUX.md',
  'docs/INSTALL-LINUX_ZH.md',
  'docs/getting_started_en.md',
  'docs/getting_started_zh.md',
  'docs/DEVELOPMENT.md',
  'docs/DEVELOPMENT_ZH.md',
  'docs/STORAGE-LAYOUT.md',
  'docs/STORAGE-LAYOUT_ZH.md',
  'docs/OPERATIONS.md',
  'docs/OPERATIONS_ZH.md',
  'docs/PROFILE-FORMATS.md',
  'docs/PROFILE-FORMATS_ZH.md',
  'docs/DIAGNOSTICS.md',
  'docs/DIAGNOSTICS_ZH.md',
  'docs/RELEASE.md',
  'docs/RELEASE_ZH.md',
  'docs/README.md',
  'docs/CLI-USAGE.md',
  'docs/TUI-GUIDE.md',
];

const SCRIPT = join(REPO, 'bootstrap/clashtui-bootstrap.sh');
const BOOTSTRAP = readFileSync(SCRIPT, 'utf8');
const TAG = BOOTSTRAP.match(/^PINNED_TAG="([^"]+)"/m)?.[1] ?? '';
const WORKFLOW = readFileSync(join(REPO, '.github/workflows/release.yml'), 'utf8');

/** Shell code fences only — prose stays prose. */
function commandsIn(text) {
  const lines = [];
  const fence = /```[ \t]*(bash|sh|console)[ \t]*\n([\s\S]*?)```/g;
  for (const block of text.matchAll(fence)) {
    for (const raw of block[2].split('\n')) {
      const line = raw.replace(/^\s*[+#]\s*/, '').trim();
      if (line.length === 0) continue;
      if (/[A-Z_]+=[^ ]*/.test(line) && !/\b(clashtui|sh|npm|node|git|curl)\b/.test(line)) continue;
      lines.push(line);
    }
  }
  return lines;
}

const allDocs = DOC_FILES.map((file) => ({ file, text: readFileSync(join(REPO, file), 'utf8') }));

test('the standard install path follows latest stable while advanced examples can pin a tag', () => {
  assert.equal(TAG, 'v1.0.0');
  const base = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8')).version;
  assert.equal(TAG, `v${base}`);
  const latestCommand = 'curl -fsSL https://github.com/She1ry/clashtui/releases/latest/download/clashtui-bootstrap.sh | sh';
  for (const file of ['README.md', 'README_ZH.md', 'docs/getting_started_en.md', 'docs/getting_started_zh.md']) {
    const text = readFileSync(join(REPO, file), 'utf8');
    assert.ok(text.includes(latestCommand), `${file} does not show the one-command latest-stable install`);
    assert.doesNotMatch(text, /gh release download/, `${file} makes users choose a tag`);
  }
  for (const { file, text } of allDocs.filter((d) => d.file !== 'docs/README.md')) {
    // Only the lines a user copies may name a version: a prose example of how a
    // tag is parsed is not an install instruction.
    const install = commandsIn(text).filter((line) => /github\.com|clashtui-(?:node|bootstrap)-/.test(line));
    assert.ok(install.length > 0 || !/clashtui-bootstrap-/.test(text), `${file} documents no install command`);
    for (const line of install) {
      for (const quoted of line.matchAll(/v\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?/g)) {
        // A file name may append an asset suffix; compare the tag portion.
        const version = quoted[0].replace(/(\.(?:sh|tgz|sha256))+$/, '').replace(/\.sha256$/, '');
        assert.equal(version, TAG, `${file} installs ${version} but ${TAG} is pinned: ${line}`);
      }
    }
  }
});

test('the documented release assets are the assets the workflow publishes', () => {
  const published = [
    `clashtui-node-${TAG}.tgz`,
    `clashtui-node-${TAG}.tgz.sha256`,
    `clashtui-bootstrap-${TAG}.sh`,
    `clashtui-bootstrap-${TAG}.sh.sha256`,
    'clashtui-node.tgz',
    'clashtui-node.tgz.sha256',
    'clashtui-bootstrap.sh',
    'clashtui-bootstrap.sh.sha256',
  ];
  assert.match(WORKFLOW, /release_assets<<ASSETS_EOF/);
  assert.match(WORKFLOW, /if \[ "\$RELEASE_PRERELEASE" = "false" \]/);
  assert.match(WORKFLOW, /files: \$\{\{ steps\.assets\.outputs\.release_assets \}\}/);

  for (const { file, text } of allDocs) {
    const named = new Set([...text.matchAll(/clashtui-(?:node|bootstrap)-[\w.-]+(?:\.sha256)?/g)].map((m) => m[0]));
    for (const name of named) {
      // `<tag>` placeholders are fine; a concrete name must be a real asset.
      if (!name.includes(TAG)) continue;
      assert.ok(published.includes(name), `${file} names ${name}, which is not published`);
    }
  }
  // The install guide must tell the reader to verify what it downloads.
  const guide = allDocs.find((d) => d.file === 'docs/INSTALL-LINUX.md').text;
  for (const asset of ['clashtui-node', 'clashtui-bootstrap']) {
    assert.match(guide, new RegExp(`sha256sum -c .*${asset.replace(/-/g, '\\-')}`));
  }
});

test('every documented clashtui command parses against the shipped CLI', () => {
  const checked = [];
  const problems = [];
  for (const { file, text } of allDocs) {
    for (const line of commandsIn(text)) {
      if (!/^clashtui(\s|$)/.test(line)) continue;
      // Placeholders stand in for real values; the parser only needs the shape.
      const argv = line
        .replace(/\$\{?[A-Z_]+\}?/g, '/tmp/clashtui-docs-placeholder')
        .replace(/<(new-)?tag>/g, TAG)
        .replace(/<DIR>/g, '/tmp/clashtui-docs-placeholder')
        .replace(/<previous-tag>|<new-tag>/g, TAG)
        // A trailing redirection or comment is shell, not an argument.
        .replace(/\s*(2>&1|>.*|#.*)$/, '')
        .split(/\s+/)
        .filter(Boolean)
        .slice(1);
      checked.push(`${file}: clashtui ${argv.join(' ')}`);
      const outcome = parse(argv);
      if ('error' in outcome && outcome.error !== null) {
        problems.push(`clashtui ${argv.join(' ')} — ${outcome.error.message ?? JSON.stringify(outcome.error)}`);
      }
    }
  }
  assert.ok(checked.length >= 12, `only ${checked.length} documented commands were checked`);
  assert.deepEqual(problems, [], 'the docs advertise a command the CLI rejects');
});

test('documented subscription URLs use synthetic hosts without embedded credentials', () => {
  for (const { file, text } of allDocs) {
    const examples = /(?:--url(?:=|\s+)|\burl:\s*)["']?(https?:\/\/[^\s"'},)]+)/g;
    for (const match of text.matchAll(examples)) {
      const url = new URL(match[1].replace(/[.;]+$/, ''));
      assert.match(url.hostname, /\.invalid$/i, `${file} uses a non-synthetic subscription host`);
      assert.equal(url.username, '', `${file} embeds a subscription username`);
      assert.equal(url.password, '', `${file} embeds a subscription password`);
    }
  }

  const hooks = readFileSync(join(REPO, 'docs/EXTENSION-HOOKS.md'), 'utf8');
  const exampleRules = [...hooks.matchAll(/DOMAIN-SUFFIX,([^,\s'"`]+),/g)].map((match) => match[1]);
  assert.ok(exampleRules.length > 0, 'the script examples no longer include a sanitized rule');
  assert.ok(exampleRules.every((host) => host.endsWith('.invalid')), 'a script example uses a real domain');
});

test('no doc presents a retired command as available', () => {
  const retired = [
    'clashtui update clashtui',
    'clashtui update mihomo',
    'clashtui migrate',
    'clashtui profile select',
    'clashtui profile update',
    'clashtui service restart',
    'clashtui service stop',
    '--config-dir',
  ];
  for (const { file, text } of allDocs) {
    for (const line of commandsIn(text)) {
      for (const verb of retired) {
        assert.ok(
          !line.includes(verb),
          `${file} still runs the retired ${verb} in a code block: ${line}`,
        );
      }
    }
  }
});

test('an asset a reader downloads is fetched from the repository that publishes it', () => {
  const repo = BOOTSTRAP.match(/^DEFAULT_REPO="([^"]+)"/m)?.[1] ?? '';
  assert.match(repo, /^[\w.-]+\/[\w.-]+$/, 'the bootstrap names no distribution repository');
  const upstream = readFileSync(join(REPO, 'docs/UPSTREAM.md'), 'utf8').match(/fork of \[`([^`]+)`\]/)?.[1] ?? '';
  assert.ok(upstream, 'docs/UPSTREAM.md no longer records the upstream repository');
  assert.notEqual(repo, upstream, `${repo} is the upstream project: it never publishes clashtui-node or clashtui-bootstrap assets`);

  const sources = [
    ...allDocs,
    ...['docs/getting_started_en.md', 'docs/getting_started_zh.md'].map((file) => ({
      file,
      text: readFileSync(join(REPO, file), 'utf8'),
    })),
  ];
  // A download is named either by the bootstrap's target repo or by a release URL.
  const fetched = /--repo[ =]+([\w.-]+\/[\w.-]+)|github\.com\/([\w.-]+\/[\w.-]+)\/releases\/download\//g;
  let seen = 0;
  for (const { file, text } of sources) {
    for (const match of text.matchAll(fetched)) {
      const named = match[1] ?? match[2];
      seen += 1;
      assert.equal(named, repo, `${file} fetches a release asset from ${named}, but ${repo} publishes them`);
    }
    // A status badge reads a public repository; an upstream badge reports another project.
    for (const match of text.matchAll(/img\.shields\.io\/github\/[a-z/]*([\w.-]+\/[\w.-]+)/g)) {
      seen += 1;
      assert.equal(match[1], repo, `${file} badges ${match[1]}, whose releases and CI are not this product's`);
    }
  }
  assert.ok(seen >= 2, 'no documented asset fetch names a repository, so nothing pins it');
});

test('the install guide covers the boundaries a user needs before installing', () => {
  const guide = allDocs.find((d) => d.file === 'docs/INSTALL-LINUX.md').text;
  const required = [
    [/'\$\{XDG_DATA_HOME:-\$HOME\/\.local\/share\}\/clashtui\/default'|\.local\/share\/clashtui\/default/, 'the default instance path'],
    [/clashtui-manager/, 'the manager unit name'],
    [/mihomo-core/, 'the core unit name'],
    [/19090/, 'the loopback controller port'],
    [/7890/, 'the mixed port'],
    [/does not import|neither reads|not imported/i, 'the no-import warning'],
    [/--dry-run/, 'a way to inspect without changing anything'],
    [/core rollback/, 'core rollback'],
    [/service remove/, 'service removal'],
    [/tar -C/, 'an instance backup command'],
    [/not a managed instance|is not running/, 'the honest refusal messages'],
    [/TUN defaults to off|TUN defaults off|TUN is off by default/i, 'the TUN boundary'],
  ];
  for (const [pattern, what] of required) {
    assert.match(guide, pattern, `docs/INSTALL-LINUX.md does not describe ${what}`);
  }
});

test('both README languages lead with the same beginner install and Mihomo scope', () => {
  const en = allDocs.find((d) => d.file === 'README.md').text;
  const zh = allDocs.find((d) => d.file === 'README_ZH.md').text;
  // Markdown wraps, so prose patterns must survive newlines inside a sentence.
  const wrap = (source) => new RegExp(source.replace(/ /g, '\\s+'), source.includes('i') ? 'i' : '');
  const pairs = [
    [wrap('latest stable version'), /最新稳定版/],
    [wrap('You do not need to choose a version'), /不需要选择版本/],
    [wrap('does not provide subscriptions or proxy nodes'), /不提供订阅或代理节点/],
    [wrap('does not change your system proxy settings'), /不会修改系统代理设置/],
    [/releases\/latest\/download\/clashtui-bootstrap\.sh/, /releases\/latest\/download\/clashtui-bootstrap\.sh/],
    [/press `3`/i, /按 `3`/],
    [/Press `2`/, /按 `2`/],
  ];
  for (const [enPattern, zhPattern] of pairs) {
    assert.match(en, enPattern, `English README is missing ${enPattern}`);
    assert.match(zh, zhPattern, `Chinese README is missing ${zhPattern}`);
  }
  // Neither README may still point at the removed example script.
  for (const text of [en, zh]) {
    assert.ok(!text.includes('examples/mihomo-cli'), 'a README still advertises the removed mihomo-cli helper');
    assert.ok(!/tun on\|off/.test(text), 'a README still advertises TUN toggling');
    assert.ok(!text.includes('gh release download'), 'a README still makes a first-time user choose a release tag');
  }
});

test('the docs index does not send a reader to a retired entry path', () => {
  const index = allDocs.find((d) => d.file === 'docs/README.md').text;
  const fences = /```[ \t]*(bash|sh|console)[ \t]*\n([\s\S]*?)```/g;
  const prose = index.replace(fences, '');
  for (const gone of ['migrate', 'profile select', 'clashtui update', '--config-dir']) {
    assert.ok(!prose.includes(gone), `docs/README.md still lists ${gone} as something to use`);
  }
  assert.match(prose, /retired|removed/i, 'the index no longer states what was retired');
  assert.match(index, /INSTALL-LINUX\.md/);
});

test('current product entry points use the maintained repository identity', () => {
  const packageJson = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8'));
  assert.equal(packageJson.license, 'MIT');
  assert.equal(packageJson.homepage, 'https://github.com/She1ry/clashtui');
  assert.equal(packageJson.repository.url, 'git+https://github.com/She1ry/clashtui.git');
  assert.equal(packageJson.bugs.url, 'https://github.com/She1ry/clashtui/issues');

  const versionSource = readFileSync(join(PACKAGE_DIR, 'src/version.ts'), 'utf8');
  assert.match(versionSource, /PKG_REPOSITORY = 'https:\/\/github\.com\/She1ry\/clashtui'/);
  const cliModel = readFileSync(join(PACKAGE_DIR, 'src/cli/model.ts'), 'utf8');
  assert.match(cliModel, /visit https:\/\/github\.com\/She1ry\/clashtui\/issues/);

  const currentDocs = [
    ...allDocs.map((doc) => doc.text),
    ...['docs/getting_started_en.md', 'docs/getting_started_zh.md', 'docs/EXTENSION-HOOKS.md']
      .map((file) => readFileSync(join(REPO, file), 'utf8')),
  ];
  for (const text of currentDocs) {
    assert.ok(!/This repository is a fork|This fork|本 fork/i.test(text), 'current product copy still uses fork-era framing');
  }

  const packageReadme = allDocs.find((doc) => doc.file === 'packages/clashtui/README.md').text;
  for (const match of packageReadme.matchAll(/https:\/\/github\.com\/She1ry\/clashtui\/blob\/main\/([^\s)]+)/g)) {
    assert.ok(existsSync(join(REPO, match[1])), `package README links to missing ${match[1]}`);
  }

  const index = allDocs.find((doc) => doc.file === 'docs/README.md').text;
  assert.match(index, /History and external ecosystem/);
  assert.match(index, /UPSTREAM\.md.*Historical project origin/);
  assert.doesNotMatch(index, /EXTENSIONS\.md/);
  for (const file of ['docs/getting_started_en.md', 'docs/getting_started_zh.md']) {
    const text = readFileSync(join(REPO, file), 'utf8');
    assert.match(text, /EXTENSION-HOOKS\.md/);
    assert.doesNotMatch(text, /\]\(\.\/EXTENSIONS\.md\)/);
  }

  const history = readFileSync(join(REPO, 'docs/UPSTREAM.md'), 'utf8');
  assert.match(history, /Historical document/);
  assert.match(history, /fork of \[`JohanChane\/clashtui`\]/);
  assert.match(history, /maintained product now lives in/);

  const retiredExtensions = readFileSync(join(REPO, 'docs/EXTENSIONS.md'), 'utf8');
  assert.match(retiredExtensions, /^# Historical extensions:/m);
  assert.match(retiredExtensions, /Historical document/);
  assert.doesNotMatch(retiredExtensions, /\(this fork\)/i);
  assert.equal(readFileSync(join(REPO, 'LICENSE'), 'utf8'), readFileSync(join(PACKAGE_DIR, 'LICENSE'), 'utf8'));
});

test('both root READMEs use the approved current dashboard image', () => {
  const imagePath = 'docs/ui-previews/optimize-tui-daily-experience/daily-overview-120x36-normal.png';
  assert.ok(existsSync(join(REPO, imagePath)), `missing screenshot: ${imagePath}`);
  for (const file of ['README.md', 'README_ZH.md']) {
    const text = allDocs.find((doc) => doc.file === file).text;
    assert.ok(text.includes(imagePath), `${file} does not show the current dashboard`);
    assert.doesNotMatch(text, /user-attachments\/assets\//, `${file} still embeds an old video`);
  }
});

const docs = allDocs.map((d) => d.text).join('\n');

test('documented bootstrap options all exist in the script', () => {
  const help = spawnSync('/bin/sh', [SCRIPT, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  const supported = new Set([...help.stdout.matchAll(/--[a-z-]+/g)].map((m) => m[0]));
  const bootstrapDocs = allDocs
    .filter((d) => /clashtui-bootstrap/.test(d.text))
    .flatMap((d) => commandsIn(d.text))
    .filter((line) => /^sh\s+["']?clashtui-bootstrap/.test(line));
  assert.ok(bootstrapDocs.length >= 2, 'no bootstrap invocation is documented');
  for (const line of bootstrapDocs) {
    for (const option of line.match(/--[a-z-]+/g) ?? []) {
      assert.ok(supported.has(option), `docs pass ${option}, the bootstrap does not accept it`);
    }
  }
  assert.ok(supported.has('--help'));
  for (const option of ['--dry-run', '--from', '--prefix', '--no-setup', '--yes', '--tag']) {
    assert.ok(supported.has(option), `the script lost ${option}`);
    assert.ok(docs.includes(option), `${option} is no longer documented`);
  }
});

test('the dependency and development docs describe the managed-only runtime', () => {
  const deps = readFileSync(join(REPO, 'docs/DEPENDENCIES.md'), 'utf8');
  const dev = readFileSync(join(REPO, 'docs/DEVELOPMENT.md'), 'utf8');

  // smol-toml survived because the retained extension feature reads extensions.toml.
  assert.match(deps, /extensions\.toml/);
  assert.ok(!/legacy importer only/.test(deps), 'DEPENDENCIES.md still calls smol-toml legacy-only');
  assert.ok(!/config\/generation\/migration/.test(deps), 'DEPENDENCIES.md still credits a migration reader');
  for (const pkg of ['ink', 'react', 'yaml', 'smol-toml']) {
    assert.ok(deps.includes(pkg), `DEPENDENCIES.md no longer lists ${pkg}`);
  }

  // The setup target is capability-based, not a distro-name allowlist.
  assert.match(deps, /does\s+not reject a distribution by ID/i);
  assert.match(deps, /Linux/);
  assert.match(deps, /systemd/);
  assert.match(deps, /OpenRC/);
  assert.match(deps, /amd64|arm64/);
  for (const text of [deps, dev]) {
    assert.ok(!/remain only for explicit migration/.test(text), 'a doc still promises a migration path');
    assert.ok(!/src\/migration|src\/profile\//.test(text), 'a doc still lists a retired source tree');
  }
  assert.match(dev, /managed instance only/i);
});
