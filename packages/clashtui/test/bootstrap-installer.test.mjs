/**
 * The release bootstrap installer, verified offline (spec: guided-installation
 * "Bootstrap installs the selected release package").
 *
 * Nothing here reaches a network or a real prefix. `uname`, `node`, `npm`,
 * `curl` and the installed `clashtui` are fakes in a private bin directory,
 * service-manager probes point at temp paths, and the cases that need no
 * downloader get a PATH holding only the tools the script may legitimately use.
 * What is asserted is what a user cannot undo: the pinned tag, refusing an
 * unverifiable tarball, and leaving an existing installation alone on failure.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const SCRIPT = fileURLToPath(new URL('../../../bootstrap/clashtui-bootstrap.sh', import.meta.url));
const PINNED = readFileSync(SCRIPT, 'utf8').match(/^PINNED_TAG="([^"]+)"/m)?.[1] ?? '';
const ESCAPED = PINNED.replace(/\./g, '\\.');
const PACKAGE_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const PRE_TAG = `${PINNED}-rc.1`;
const PRE_ESCAPED = PRE_TAG.replace(/\./g, '\\.');
const PTY_RUNNER = String.raw`
import os, pty, select, sys, time

pid, master = pty.fork()
if pid == 0:
    os.execvpe('/bin/sh', ['/bin/sh', '-c', sys.argv[1]], os.environ)

output = bytearray()
sent_confirmation = False
status = None
deadline = time.monotonic() + 15
while time.monotonic() < deadline:
    readable, _, _ = select.select([master], [], [], 0.1)
    if readable:
        try:
            chunk = os.read(master, 4096)
        except OSError:
            chunk = b''
        if chunk:
            output.extend(chunk)
        if not sent_confirmation and b'Install ClashTui (' in output:
            os.write(master, b'y\n')
            sent_confirmation = True
    child, child_status = os.waitpid(pid, os.WNOHANG)
    if child:
        status = child_status
        break

if status is None:
    os.kill(pid, 9)
    _, status = os.waitpid(pid, 0)
    print(output.decode('utf-8', 'replace'))
    raise SystemExit(124)

print(output.decode('utf-8', 'replace'))
raise SystemExit(os.waitstatus_to_exitcode(status))
`;

/** Tools the script legitimately calls besides the ones being faked. */
const ESSENTIAL = [
  'awk', 'cat', 'cp', 'cut', 'grep', 'head', 'mkdir', 'mktemp', 'rm', 'sed', 'sha256sum',
];

const unameScript = (sys, machine) => [
  '#!/bin/sh',
  'case "$1" in',
  `  -s) printf '${sys}\\n' ;;`,
  `  -m) printf '${machine}\\n' ;;`,
  '  *) printf unknown\\n ;;',
  'esac',
  '',
].join('\n');

function sandbox(facts = {}) {
  const home = mkdtempSync(join(tmpdir(), 'clashtui-bootstrap-'));
  const bin = join(home, 'fakebin');
  const minbin = join(home, 'minbin');
  const calls = join(home, 'calls');
  mkdirSync(bin, { recursive: true });
  mkdirSync(minbin, { recursive: true });
  mkdirSync(calls, { recursive: true });
  const systemd = join(home, 'systemd-running');
  if (facts.systemd !== false) mkdirSync(systemd, { recursive: true });
  const openrcSoftlevel = join(home, 'openrc-running', 'softlevel');
  if (facts.openrc === true) {
    mkdirSync(join(home, 'openrc-running'), { recursive: true });
    writeFileSync(openrcSoftlevel, 'default\n');
  }
  const hostPath = (process.env.PATH ?? '').split(delimiter);
  for (const tool of ESSENTIAL) {
    const source = hostPath
      .map((directory) => join(directory, tool))
      .find((candidate) => existsSync(candidate));
    if (source !== undefined) symlinkSync(source, join(minbin, tool));
  }

  const record = (name) => `printf '%s\\n' "$*" >> "${calls}/${name}";`;
  const file = (name, text) => {
    writeFileSync(join(bin, name), text, { mode: 0o755 });
  };

  file('uname', facts.uname ?? unameScript(facts.sys ?? 'Linux', facts.machine ?? 'x86_64'));
  file('node', `#!/bin/sh\n${record('node')}printf '${facts.node ?? 'v22.11.0'}\\n'\n`);
  // `npm --version` must answer; an install must leave a usable entry point,
  // because that is what a real linked package does.
  file(
    'npm',
    facts.npm === false
      ? '#!/bin/sh\nexit 127\n'
      : [
          '#!/bin/sh',
          `if [ "$1" = "--version" ]; then printf '${facts.npmVersion ?? '10.9.0'}\\n'; exit ${facts.npmVersion === null ? 1 : 0}; fi`,
          record('npm'),
          'prefix=""',
          'while [ "$#" -gt 0 ]; do [ "$1" = "--prefix" ] && prefix="$2"; shift; done',
          `if [ "${facts.npmExit ?? 0}" -eq 0 ] && [ -n "$prefix" ] && [ -w "$prefix" ]; then mkdir -p "$prefix/bin"; cp "$(dirname "$0")/clashtui" "$prefix/bin/clashtui"; fi`,
          `exit ${facts.npmExit ?? 0}`,
          '',
        ].join('\n'),
  );
  file('systemctl', `#!/bin/sh\n${record('systemctl')}exit 0\n`);
  if (facts.downloaders !== 'none') {
    file(
      'curl',
      [
        '#!/bin/sh',
        record('curl'),
        'url=""; out=""',
        'while [ "$#" -gt 0 ]; do',
        '  case "$1" in -o) out="$2"; shift 2 ;; *) url="$1"; shift ;; esac',
        'done',
        'for want in $CURL_SERVE; do',
        '  if [ "$want" = "$url" ]; then cp "$want" "$out"; exit 0; fi',
        'done',
        'exit 22',
        '',
      ].join('\n'),
    );
  }
  file(
    'clashtui',
    [
      '#!/bin/sh',
      record('clashtui'),
      'if [ -n "$CLASHTUI_TTY_MARKER" ]; then if [ -t 0 ]; then printf tty > "$CLASHTUI_TTY_MARKER"; else printf no-tty > "$CLASHTUI_TTY_MARKER"; fi; fi',
      "printf 'clashtui fake\\n'",
      '',
    ].join('\n'),
  );

  const path = facts.downloaders === 'none' ? `${bin}:${minbin}` : `${bin}:/usr/bin:/bin`;
  return {
    home,
    bin,
    minbin,
    calls,
    systemd,
    prefix: join(home, '.local'),
    seedExisting(version = '0.1.0') {
      mkdirSync(join(this.prefix, 'bin'), { recursive: true });
      writeFileSync(join(this.prefix, 'bin', 'clashtui'), `#!/bin/sh\n# ${version}\n`, { mode: 0o755 });
    },
    read(name) {
      const path = join(calls, name);
      return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean) : [];
    },
    /** True when the fake binary was executed, whatever arguments it got. */
    ran(name) {
      return existsSync(join(calls, name));
    },
    run(args = [], extra = {}) {
      const result = spawnSync('/bin/sh', [SCRIPT, ...args], {
        encoding: 'utf8',
        cwd: home,
        env: {
          PATH: path,
          HOME: home,
          TMPDIR: tmpdir(),
          CLASHTUI_SYSTEMD_DIR: systemd,
          CLASHTUI_OPENRC_SOFTLEVEL: openrcSoftlevel,
          ...extra,
        },
      });
      return {
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        status: result.status,
        text: `${result.stdout ?? ''}${result.stderr ?? ''}`,
      };
    },
  };
}

/** A tarball-shaped file plus the sidecar the release publishes beside it. */
function localPackage(box, { tamper = false } = {}) {
  const payload = 'clashtui-fake-package';
  const tarball = join(box.home, 'clashtui-node.tgz');
  writeFileSync(tarball, payload);
  const digest = createHash('sha256').update(tamper ? 'other bytes' : payload).digest('hex');
  writeFileSync(`${tarball}.sha256`, `${digest}  clashtui-node-${PINNED}.tgz\n`);
  return { tarball, digest };
}

test('the default bootstrap follows latest stable; an explicit tag stays pinned', () => {
  assert.equal(PINNED, `v${PACKAGE_VERSION}`, `PINNED_TAG is ${PINNED}`);
  const run = sandbox().run(['--dry-run', '--no-setup']);
  assert.equal(run.status, 0, run.text);
  assert.match(run.text, /release\s+latest stable release/);
  assert.match(run.text, /asset\s+clashtui-node\.tgz/);
  assert.match(run.text, /github\.com\/She1ry\/clashtui\/releases\/latest\/download\/clashtui-node\.tgz/);

  const stable = sandbox().run(['--dry-run', '--no-setup', '--tag', PINNED]);
  assert.equal(stable.status, 0, stable.text);
  assert.match(stable.text, new RegExp(`release\\s+${ESCAPED} \\(stable release\\)`));
  assert.match(stable.text, new RegExp(`github\\.com/She1ry/clashtui/releases/download/${ESCAPED}/clashtui-node-${ESCAPED}\\.tgz`));

  const prerelease = sandbox().run(['--dry-run', '--no-setup', '--tag', PRE_TAG]);
  assert.equal(prerelease.status, 0, prerelease.text);
  assert.match(prerelease.text, new RegExp(`release\\s+${PRE_ESCAPED} \\(prerelease release\\)`));
});

test('a dry run fetches nothing, writes nothing and still names every step', () => {
  const box = sandbox();
  const run = box.run(['--dry-run']);

  assert.equal(run.status, 0, run.text);
  assert.match(run.text, /Dry run: nothing will be fetched, written or installed/);
  assert.match(run.text, /fetch https:\/\/github\.com\/.*\.tgz$/m);
  assert.match(run.text, /\.tgz\.sha256/);
  assert.match(run.text, /verify SHA-256 against/);
  assert.match(run.text, new RegExp(`npm install --global --prefix ${box.prefix.replace(/\./g, '\\.')} --omit=dev`));
  assert.match(run.text, /first-run setup asks before any privileged step/);
  assert.match(run.text, /PATH guidance/);
  assert.deepEqual(box.read('curl'), [], 'a dry run hit the network');
  assert.deepEqual(box.read('npm'), [], 'a dry run installed something');
  assert.equal(existsSync(box.prefix), false, 'a dry run created the prefix');
});

test('an unmet host requirement is listed and changes nothing', () => {
  const cases = [
    { facts: { sys: 'Darwin' }, want: /linux/ },
    { facts: { machine: 'riscv64' }, want: /architecture/ },
    { facts: { node: 'v20.18.0' }, want: /node/ },
    { facts: { npm: false }, want: /npm/ },
    { facts: { npmVersion: null }, want: /npm/ },
  ];
  for (const { facts, want } of cases) {
    const box = sandbox(facts);
    const run = box.run(['--dry-run']);
    assert.equal(run.status, 2, `${JSON.stringify(facts)}: ${run.text}`);
    assert.match(run.stderr, /this host is not ready/);
    assert.match(run.stderr, want);
    assert.match(run.stderr, /nothing was downloaded, installed or changed/);
    // The refusal says what it saw, so the user can identify the unmet requirement.
    assert.match(run.text, new RegExp(`host\\s+${facts.sys ?? 'Linux'}\\s+${facts.machine ?? 'x86_64'}`), run.text);
    assert.deepEqual(box.read('curl'), [], 'an unsupported host was still fetched from');
    assert.deepEqual(box.read('npm').filter((l) => l.startsWith('install')), []);
    assert.deepEqual(
      readdirSync(box.home).filter((n) => !['fakebin', 'minbin', 'calls', 'systemd-running', 'openrc-running'].includes(n)),
      [],
      'an unsupported host left files in HOME',
    );
  }
});

test('several unmet requirements are all reported', () => {
  const box = sandbox({ sys: 'Darwin', machine: 'riscv64', node: 'v18.0.0', npm: false, systemd: false });
  const run = box.run(['--dry-run']);
  assert.equal(run.status, 2, run.text);
  assert.match(run.stderr, /not ready: linux architecture node npm/);
});

test('systemd, OpenRC and no-init service modes all pass bootstrap dry-run preflight', () => {
  const cases = [
    { facts: {}, expected: 'systemd' },
    { facts: { systemd: false, openrc: true }, expected: 'openrc' },
    { facts: { systemd: false }, expected: 'external' },
  ];
  for (const { facts, expected } of cases) {
    const box = sandbox(facts);
    const before = readdirSync(box.home).sort();
    const run = box.run(['--dry-run', '--no-setup']);
    assert.equal(run.status, 0, `${expected}: ${run.text}`);
    assert.match(run.stdout, new RegExp(`services\\s+${expected}`));
    assert.deepEqual(box.read('curl'), [], `${expected} dry-run fetched an asset`);
    assert.deepEqual(box.read('npm'), [], `${expected} dry-run installed a package`);
    assert.deepEqual(readdirSync(box.home).sort(), before, `${expected} dry-run changed HOME`);
    assert.equal(existsSync(box.prefix), false, `${expected} dry-run created the prefix`);
  }
});

test('a relative prefix is a host problem, not a path under cwd', () => {
  const box = sandbox();
  const run = box.run(['--dry-run', '--prefix', 'relative/.local']);
  assert.equal(run.status, 2, run.text);
  assert.match(run.stderr, /prefix/);
  assert.equal(existsSync(join(box.home, 'relative')), false);
});

test('a tag that is not a version is refused', () => {
  const box = sandbox();
  for (const tag of ['latest', 'stable', 'no-v-prefix']) {
    const run = box.run(['--dry-run', '--tag', tag]);
    assert.equal(run.status, 2, tag);
    assert.match(run.stderr, /not a version/);
  }
});

test('an unverifiable local tarball is refused before anything is installed', () => {
  const box = sandbox();
  box.seedExisting();
  const before = readFileSync(join(box.prefix, 'bin', 'clashtui'), 'utf8');
  const { tarball } = localPackage(box);
  chmodSync(`${tarball}.sha256`, 0o000);
  const noSidecar = join(box.home, 'nobody.tgz');
  writeFileSync(noSidecar, 'payload');

  const unreadable = box.run(['--from', tarball, '--yes']);
  assert.equal(unreadable.status, 1, unreadable.text);
  assert.match(unreadable.text, /cannot be verified/);
  chmodSync(`${tarball}.sha256`, 0o644);

  const missing = box.run(['--from', noSidecar, '--yes']);
  assert.equal(missing.status, 1, missing.text);
  assert.match(missing.text, /\.sha256 beside the local tarball/);
  assert.match(missing.text, /nothing was installed/);
  assert.equal(box.run(['--from', join(box.home, 'nope.tgz'), '--yes']).status, 2);

  assert.deepEqual(box.read('npm').filter((l) => l.startsWith('install')), [], 'an unverifiable package reached npm');
  assert.equal(readFileSync(join(box.prefix, 'bin', 'clashtui'), 'utf8'), before, 'the existing install changed');
});

test('a checksum mismatch stops the install and keeps what is already there', () => {
  const box = sandbox();
  box.seedExisting();
  const before = readFileSync(join(box.prefix, 'bin', 'clashtui'), 'utf8');
  const { tarball, digest } = localPackage(box, { tamper: true });

  const run = box.run(['--from', tarball, '--yes', '--no-setup']);
  assert.equal(run.status, 1, run.text);
  assert.match(run.text, /checksum verification FAILED/);
  assert.match(run.text, new RegExp(`expected ${digest}`));
  assert.match(run.text, /actual   [0-9a-f]{64}/);
  assert.match(run.text, /the package was not installed/);
  assert.ok(!run.text.includes('clashtui fake'), 'setup launched after a failed checksum');
  assert.deepEqual(box.read('npm').filter((l) => l.startsWith('install')), [], 'a mismatched package reached npm');
  assert.equal(readFileSync(join(box.prefix, 'bin', 'clashtui'), 'utf8'), before);
});

test('a verified package installs into the user prefix and prints the setup command without a terminal', () => {
  const box = sandbox();
  const { tarball, digest } = localPackage(box);

  const run = box.run(['--from', tarball, '--yes', '--no-setup']);
  assert.equal(run.status, 0, run.text);
  assert.match(run.text, new RegExp(`verified ${digest}`));
  const installs = box.read('npm');
  assert.equal(installs.length, 1, installs.join(' | '));
  assert.match(installs[0], /^install --global --prefix .* --omit=dev /);
  assert.ok(installs[0].includes(tarball), 'npm was given another file');
  // The bootstrap runs as the user and never reaches for root.
  for (const line of [...installs, ...box.read('systemctl')]) {
    assert.ok(!/\bsudo\b/.test(line), `the bootstrap elevated: ${line}`);
  }
  assert.match(run.text, /is not on PATH in this shell/);
  assert.match(run.text, /For this shell, run/);
  assert.match(run.text, /export PATH="/);
  assert.match(run.text, /For future interactive Bash shells/);
  assert.match(run.text, /printf '%s\\n'/);
  assert.match(run.text, /full path/);
  assert.match(run.text, /Run '.*\/bin\/clashtui' for first-run setup/);
  assert.equal(box.ran('clashtui'), false, 'setup launched without an interactive terminal');
});

test('a curl-piped bootstrap keeps its confirmation and first-run TUI on the terminal', () => {
  const box = sandbox();
  const { tarball } = localPackage(box);
  const marker = join(box.home, 'tui-stdin');
  const command = 'cat "$CLASHTUI_SCRIPT" | /bin/sh -s -- --from "$CLASHTUI_PACKAGE"';
  const run = spawnSync('python3', ['-c', PTY_RUNNER, command], {
    encoding: 'utf8',
    timeout: 20000,
    env: {
      PATH: `${box.bin}:/usr/bin:/bin`,
      HOME: box.home,
      TMPDIR: tmpdir(),
      TERM: 'xterm',
      CLASHTUI_SYSTEMD_DIR: box.systemd,
      CLASHTUI_OPENRC_SOFTLEVEL: join(box.home, 'openrc-running', 'softlevel'),
      CLASHTUI_SCRIPT: SCRIPT,
      CLASHTUI_PACKAGE: tarball,
      CLASHTUI_TTY_MARKER: marker,
    },
  });
  assert.equal(run.status, 0, `${run.stdout ?? ''}${run.stderr ?? ''}`);
  assert.match(run.stdout, /Install ClashTui \(latest stable release\)/);
  assert.match(run.stdout, /Starting first-run setup/);
  assert.equal(readFileSync(marker, 'utf8'), 'tty');
  assert.ok(box.ran('clashtui'), 'the first-run interface was not launched');
});

test('PATH already containing the prefix silences the guidance', () => {
  const box = sandbox();
  const { tarball } = localPackage(box);
  mkdirSync(join(box.prefix, 'bin'), { recursive: true });
  const run = box.run(['--from', tarball, '--yes', '--no-setup'], {
    PATH: `${box.bin}:/usr/bin:/bin:${join(box.prefix, 'bin')}`,
  });
  assert.equal(run.status, 0, run.text);
  assert.ok(!run.text.includes('is not on PATH'), run.text);
  assert.match(run.text, /installed\. Run '.*clashtui' for first-run setup/);
});

test('--no-setup installs without launching anything', () => {
  const box = sandbox();
  const { tarball } = localPackage(box);
  const run = box.run(['--from', tarball, '--yes', '--no-setup']);
  assert.equal(run.status, 0, run.text);
  assert.ok(!box.ran('clashtui'), 'the interface was started anyway');
});

test('a failed npm install is reported and the old install survives', () => {
  const box = sandbox({ npmExit: 1 });
  box.seedExisting('0.2.0');
  const before = readFileSync(join(box.prefix, 'bin', 'clashtui'), 'utf8');
  const { tarball } = localPackage(box);
  const run = box.run(['--from', tarball, '--yes']);
  assert.equal(run.status, 1, run.text);
  assert.match(run.text, /npm install failed; the previous installation is untouched/);
  assert.equal(readFileSync(join(box.prefix, 'bin', 'clashtui'), 'utf8'), before);
});

test('an install that leaves no entry point is not claimed as ready', () => {
  const box = sandbox();
  const { tarball } = localPackage(box);
  // npm reports success (and still answers --version) but installs nothing.
  writeFileSync(
    join(box.bin, 'npm'),
    "#!/bin/sh\n[ \"$1\" = \"--version\" ] && printf '10.9.0\\n'\nexit 0\n",
    { mode: 0o755 },
  );
  const run = box.run(['--from', tarball, '--yes']);
  assert.equal(run.status, 1, run.text);
  assert.match(run.text, /is missing after install/);
  assert.ok(!run.text.includes('clashtui fake'));
});

test('a prefix the user cannot write is refused without elevating', () => {
  const box = sandbox();
  const { tarball } = localPackage(box);
  mkdirSync(box.prefix, { recursive: true });
  chmodSync(box.prefix, 0o500);
  try {
    const run = box.run(['--from', tarball, '--yes', '--no-setup']);
    if (process.getuid?.() === 0) {
      // Root can write a 0o500 directory, so this box cannot prove the rule.
      assert.ok(run.status === 0 || run.status === 1, run.text);
      return;
    }
    assert.equal(run.status, 1, run.text);
    assert.match(run.text, /not writable by the current user/);
    assert.match(run.text, /never elevates/);
    assert.deepEqual(box.read('npm').filter((l) => l.startsWith('install')), []);
  } finally {
    chmodSync(box.prefix, 0o755);
  }
});

test('without a downloader the bootstrap points at --from instead of guessing', () => {
  const box = sandbox({ downloaders: 'none' });
  const run = box.run(['--no-setup']);
  assert.equal(run.status, 2, run.text);
  assert.match(run.stderr, /neither curl nor wget/);
  assert.match(run.stderr, /--from FILE/);
  assert.match(run.stderr, /nothing was changed/);
  assert.deepEqual(box.read('npm').filter((l) => l.startsWith('install')), []);
});

test('a downloaded asset is verified against its published sidecar', () => {
  const box = sandbox();
  const publish = join(box.home, 'publish');
  mkdirSync(publish, { recursive: true });
  const payload = 'clashtui-release-bytes';
  const asset = 'clashtui-node.tgz';
  writeFileSync(join(publish, asset), payload);
  const digest = createHash('sha256').update(payload).digest('hex');
  writeFileSync(join(publish, `${asset}.sha256`), `${digest}  ${asset}\n`);
  // base-url is the directory the fake curl resolves assets from, so the served
  // URLs are the local file paths themselves.
  const serve = `${publish}/${asset} ${publish}/${asset}.sha256`;

  const good = box.run(['--base-url', publish, '--yes', '--no-setup'], { CURL_SERVE: serve });
  assert.equal(good.status, 0, good.text);
  assert.ok(box.read('curl')[0].includes(`${publish}/clashtui-node.tgz`));
  assert.ok(box.read('curl')[1].includes(`${publish}/clashtui-node.tgz.sha256`));
  assert.match(good.text, new RegExp(`verified ${digest}`));
  assert.equal(box.read('curl').length, 2, 'both the asset and its sidecar should be fetched');
  assert.equal(box.read('npm').length, 1);

  const pinnedBox = sandbox();
  const pinnedPublish = join(pinnedBox.home, 'publish');
  mkdirSync(pinnedPublish, { recursive: true });
  const pinnedAsset = `clashtui-node-${PINNED}.tgz`;
  writeFileSync(join(pinnedPublish, pinnedAsset), payload);
  writeFileSync(join(pinnedPublish, `${pinnedAsset}.sha256`), `${digest}  ${pinnedAsset}\n`);
  const pinnedRun = pinnedBox.run(['--base-url', pinnedPublish, '--tag', PINNED, '--yes', '--no-setup'], {
    CURL_SERVE: `${pinnedPublish}/${pinnedAsset} ${pinnedPublish}/${pinnedAsset}.sha256`,
  });
  assert.equal(pinnedRun.status, 0, pinnedRun.text);
  assert.ok(pinnedBox.read('curl')[0].includes(`${pinnedPublish}/clashtui-node-${PINNED}.tgz`));
  assert.ok(pinnedBox.read('curl')[1].includes(`${pinnedPublish}/clashtui-node-${PINNED}.tgz.sha256`));

  // Sidecar content that does not describe the downloaded bytes must be fatal.
  const box2 = sandbox();
  const publish2 = join(box2.home, 'publish');
  mkdirSync(publish2, { recursive: true });
  writeFileSync(join(publish2, asset), 'different bytes');
  writeFileSync(join(publish2, `${asset}.sha256`), `${digest}  ${asset}\n`);
  const bad = box2.run(['--base-url', publish2, '--yes', '--no-setup'], {
    CURL_SERVE: `${publish2}/${asset} ${publish2}/${asset}.sha256`,
  });
  assert.equal(bad.status, 1, bad.text);
  assert.match(bad.text, /checksum verification FAILED/);
  assert.deepEqual(box2.read('npm'), [], 'a mismatched download was installed');
});

test('a missing sidecar or asset is reported as unavailable, not as success', () => {
  const box = sandbox();
  const publish = join(box.home, 'publish');
  mkdirSync(publish, { recursive: true });
  const asset = 'clashtui-node.tgz';
  writeFileSync(join(publish, asset), 'bytes');
  const run = box.run(['--base-url', publish, '--yes', '--no-setup'], {
    CURL_SERVE: `${publish}/${asset}`,
  });
  assert.equal(run.status, 1, run.text);
  assert.match(run.text, /SHA-256 sidecar could not be fetched/);
  assert.match(run.text, /existing installation is unchanged/);
  assert.deepEqual(box.read('npm'), []);

  const nothing = sandbox().run(['--base-url', join(box.home, 'nowhere'), '--yes', '--no-setup'], {
    CURL_SERVE: '',
  });
  assert.equal(nothing.status, 1, nothing.text);
  assert.match(nothing.text, /could not be fetched/);
  assert.match(nothing.text, /nothing was installed/);
});

test('every failure path leaves an existing installation byte-identical', () => {
  const box = sandbox();
  box.seedExisting('0.2.0');
  const target = join(box.prefix, 'bin', 'clashtui');
  const before = readFileSync(target, 'utf8');
  const { tarball } = localPackage(box, { tamper: true });
  const runs = [
    box.run(['--base-url', join(box.home, 'nowhere'), '--yes', '--no-setup'], { CURL_SERVE: '' }),
    box.run(['--from', tarball, '--yes', '--no-setup']),
    box.run(['--from', join(box.home, 'absent.tgz'), '--yes']),
    box.run(['--tag', 'latest', '--yes']),
    sandbox({ node: 'v18.0.0' }).run(['--yes']),
  ];
  for (const run of runs) {
    assert.notEqual(run.status, 0, run.text);
    assert.deepEqual(box.read('npm').filter((l) => l.startsWith('install')), [], run.text);
  }
  assert.equal(readFileSync(target, 'utf8'), before);
  assert.equal(before, '#!/bin/sh\n# 0.2.0\n');
});
