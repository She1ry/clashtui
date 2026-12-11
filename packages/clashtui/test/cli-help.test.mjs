/**
 * Help and version parity against the Rust baselines in tests/baseline/cli.
 *
 * The expected files are captured from the Rust binary (task 1.1); a diff here
 * means the TypeScript renderer deviates from clap 4.5.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FULL_VERSION, PKG_VERSION, renderHelp, ROOT_COMMAND } from '../dist/index.js';
import { cli } from './helpers.mjs';

// Byte-for-byte Rust fixtures are no longer a gate (spec: mihomo-only-maintenance
// "Product contracts replace migration byte parity"); what must hold is that each
// managed leaf renders, agrees between its two help entries, and documents its
// own options.
const helpCases = [
  [['profile', 'use', '--help'], 'clashtui profile use', ['--name', '--json']],
  [['profile', 'refresh', '-h'], 'clashtui profile refresh', ['--name', '--no-wait']],
  [['service', 'install', '--help'], 'clashtui service install', ['--json']],
  [['core', 'install', '--help'], 'clashtui core install', ['--channel']],
  [['override', 'import', '--help'], 'clashtui override import', ['--kind', '--file', '--follow']],
  [['mode', '--help'], 'clashtui mode', ['rule', 'direct', 'global']],
  [['daemon', 'stop', '--help'], 'clashtui daemon stop', ['--json']],
];

for (const [args, binPath, options] of helpCases) {
  test(`help renders ${binPath}`, () => {
    const result = cli(args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.match(result.stdout, new RegExp(`Usage: ${binPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    for (const option of options) {
      assert.ok(
        result.stdout.includes(option),
        `${binPath} help omits ${option}`,
      );
    }
  });
}

test('help subcommand prints the same long help as --help', () => {
  for (const [args, binPath] of helpCases) {
    const path = args.slice(0, -1);
    const viaSubcommand = cli(['help', ...path]);
    const viaFlag = cli([...path, '--help']);
    assert.equal(viaSubcommand.status, 0, binPath);
    assert.equal(viaSubcommand.stdout, viaFlag.stdout, `help ${path.join(' ')}`);
    assert.match(viaSubcommand.stdout, /Usage:/);
  }
});

test('nested help subcommand resolves from any level', () => {
  const profileList = cli(['profile', 'help', 'list']);
  assert.equal(profileList.status, 0);
  assert.equal(profileList.stdout, cli(['profile', 'list', '--help']).stdout);

  const modeRule = cli(['mode', 'help', 'rule']);
  assert.equal(modeRule.status, 0);
  assert.equal(modeRule.stdout, cli(['mode', 'rule', '--help']).stdout);
});

test('help help prints the synthetic help command', () => {
  const result = cli(['help', 'help']);
  assert.equal(result.status, 0);
  assert.equal(
    result.stdout,
    [
      'Print this message or the help of the given subcommand(s)',
      '',
      'Usage: clashtui help [COMMAND]...',
      '',
      'Arguments:',
      '  [COMMAND]...  Print help for the subcommand(s)',
      '',
    ].join('\n'),
  );
});

test('version metadata matches the build stamp', () => {
  const long = cli(['--version']);
  assert.equal(long.status, 0);
  assert.equal(long.stderr, '');
  assert.equal(long.stdout, `clashtui ${FULL_VERSION}\n`);

  const short = cli(['-V']);
  assert.equal(short.status, 0);
  assert.equal(short.stdout, `clashtui ${PKG_VERSION}\n`);

  const packageVersion = PKG_VERSION.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const fullVersion = new RegExp(`^${packageVersion}(?:-[0-9a-f]+(?:-dirty)?)?$`);
  assert.match(FULL_VERSION, fullVersion);
  // The build stamp must stay recognizable without depending on a captured
  // snapshot of the commit that produced it.
  assert.match(long.stdout, new RegExp(`^clashtui ${packageVersion}(?:-[0-9a-f]+(?:-dirty)?)?\\n$`));
});

test('long and short help differ exactly where clap says they do', () => {
  const long = cli(['--help']).stdout;
  const short = cli(['-h']).stdout;
  assert.match(long, /Print help \(see a summary with '-h'\)/);
  assert.match(short, /Print help \(see more with '--help'\)/);
  assert.match(long, /Mihomo \(Clash\.Meta\) TUI Client/);
  assert.match(short, /A Mihomo TUI and management client/);
});

test('every command and option appears in its rendered help', () => {
  const seen = new Set();
  const walk = (command) => {
    seen.add(command);
    const help = renderHelp(command, true);
    for (const option of command.options) {
      assert.ok(help.includes(`--${option.long}`), `${command.binPath} --${option.long}`);
    }
    for (const sub of command.subcommands) {
      assert.ok(help.includes(sub.name), `${command.binPath} subcommand ${sub.name}`);
      walk(sub);
    }
  };
  walk(ROOT_COMMAND);
  assert.ok(seen.size > 1);
});
