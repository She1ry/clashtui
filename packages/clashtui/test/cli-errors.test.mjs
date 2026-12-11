/**
 * Parse-error parity: captured clap fixtures plus the boundary cases probed
 * from the Rust binary while implementing task 1.3.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cli } from './helpers.mjs';

const errorCases = [
  ['err_unknown_subcommand', ['bogus'], 'error: unrecognized subcommand \'bogus\''],
  ['err_unknown_flag', ['profile', 'list', '--bogus'], "error: unexpected argument '--bogus' found"],
  ['err_unknown_removed_option', ['profile', 'list', '--type=url'], "error: unexpected argument '--type' found"],
];

for (const [name, args, expected] of errorCases) {
  test(name, () => {
    const result = cli(args);
    assert.equal(result.status, 2, `${args.join(' ')}: ${result.stderr}`);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  });
}

/** Rendered clap error for quick exact assertions. */
function errorFor(args) {
  return cli(args).stderr;
}

test('require_equals rejects the space form', () => {
  assert.equal(
    errorFor(['--instance', '/x']),
    [
      "error: equal sign is needed when assigning values to '--instance=<DIR>'",
      '',
      'Usage: clashtui [OPTIONS] [COMMAND]',
      '',
      "For more information, try '--help'.",
      '',
    ].join('\n'),
  );
});

test('unknown options and subcommands suggest near matches', () => {
  assert.equal(
    errorFor(['profile', 'use', '--nam']),
    [
      "error: unexpected argument '--nam' found",
      '',
      "  tip: a similar argument exists: '--name'",
      '',
      'Usage: clashtui profile use --name <NAME>',
      '',
      "For more information, try '--help'.",
      '',
    ].join('\n'),
  );

  assert.equal(
    errorFor(['profile', 'lst']),
    [
      "error: unrecognized subcommand 'lst'",
      '',
      "  tip: a similar subcommand exists: 'list'",
      '',
      'Usage: clashtui profile <COMMAND>',
      '',
      "For more information, try '--help'.",
      '',
    ].join('\n'),
  );

  assert.equal(
    errorFor(['core', 'install', '--chann']),
    [
      "error: unexpected argument '--chann' found",
      '',
      "  tip: a similar argument exists: '--channel'",
      '',
      'Usage: clashtui core install --channel <CHANNEL>',
      '',
      "For more information, try '--help'.",
      '',
    ].join('\n'),
  );
});

test('invalid enum values include possible values and a tip', () => {
  assert.equal(
    errorFor(['core', 'install', '--channel=bogus']),
    [
      "error: invalid value 'bogus' for '--channel <CHANNEL>'",
      '  [possible values: stable, alpha]',
      '',
      "For more information, try '--help'.",
      '',
    ].join('\n'),
  );

  assert.equal(
    errorFor(['core', 'install', '--channel=sta']),
    [
      "error: invalid value 'sta' for '--channel <CHANNEL>'",
      '  [possible values: stable, alpha]',
      '',
      "  tip: a similar value exists: 'stable'",
      '',
      "For more information, try '--help'.",
      '',
    ].join('\n'),
  );

  assert.equal(
    errorFor(['core', 'install', '--channel=']),
    [
      "error: a value is required for '--channel <CHANNEL>' but none was supplied",
      '  [possible values: stable, alpha]',
      '',
      "For more information, try '--help'.",
      '',
    ].join('\n'),
  );
});

test('missing values, duplicate options and stray values', () => {
  assert.equal(
    errorFor(['profile', 'use', '--name']),
    [
      "error: a value is required for '--name <NAME>' but none was supplied",
      '',
      "For more information, try '--help'.",
      '',
    ].join('\n'),
  );

  assert.equal(
    errorFor(['profile', 'use', '--name', 'a', '--name', 'b']),
    [
      "error: the argument '--name <NAME>' cannot be used multiple times",
      '',
      'Usage: clashtui profile use [OPTIONS]',
      '',
      "For more information, try '--help'.",
      '',
    ].join('\n'),
  );

  assert.equal(
    errorFor(['schedule', 'set', '--interval', '600', '--interval', '700']),
    [
      "error: the argument '--interval <SECONDS>' cannot be used multiple times",
      '',
      'Usage: clashtui schedule set [OPTIONS]',
      '',
      "For more information, try '--help'.",
      '',
    ].join('\n'),
  );

  assert.equal(
    errorFor(['--verbose=2']),
    [
      "error: unexpected value '2' for '--verbose...' found; no more were expected",
      '',
      'Usage: clashtui --verbose...',
      '',
      "For more information, try '--help'.",
      '',
    ].join('\n'),
  );

  assert.equal(
    errorFor(['profile', 'refresh', '--no-wait=true']),
    [
      "error: unexpected value 'true' for '--no-wait' found; no more were expected",
      '',
      'Usage: clashtui profile refresh --no-wait',
      '',
      "For more information, try '--help'.",
      '',
    ].join('\n'),
  );
});

// The retired `profile select --json` was the model's only `requires` option, so
// that parser branch has no product subject left. It stays implemented and is
// covered by `every option parses on its own at its own level` in
// cli-parse.test.mjs rather than by a route the release no longer offers.

test('double dash stops option parsing but not subcommand lookup', () => {
  assert.equal(errorFor(['--', '--version']).split('\n')[0], "error: unrecognized subcommand '--version'");

  assert.equal(
    errorFor(['profile', 'list', '--', '--name-only']),
    [
      "error: unexpected argument '--name-only' found",
      '',
      'Usage: clashtui profile list [OPTIONS]',
      '',
      "For more information, try '--help'.",
      '',
    ].join('\n'),
  );
});

test('help subcommand rejects options as target names', () => {
  assert.equal(errorFor(['help', '--help']).split('\n')[0], "error: unrecognized subcommand '--help'");

  // Unlike a normal unknown subcommand, clap's help walker never suggests a
  // near match, even when one exists (`--help` vs `help`).
  const nested = errorFor(['help', 'profile', '--help']);
  assert.equal(nested.split('\n')[0], "error: unrecognized subcommand '--help'");
  assert.ok(!nested.includes('tip:'));
});

test('built-in help and version flags reject an inline value', () => {
  assert.equal(
    errorFor(['--help=x']),
    [
      "error: unexpected value 'x' for '--help' found; no more were expected",
      '',
      'Usage: clashtui --help',
      '',
      "For more information, try '--help'.",
      '',
    ].join('\n'),
  );

  assert.equal(
    errorFor(['--version=x']).split('\n')[0],
    "error: unexpected value 'x' for '--version' found; no more were expected",
  );
});

test('missing required subcommands print help to stderr', () => {
  for (const args of [['profile'], ['service'], ['core'], ['daemon']]) {
    const result = cli(args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Usage: clashtui /);
  }
  const coreOnly = cli(['core']);
  assert.match(coreOnly.stderr, /Usage: clashtui core/);
  assert.match(coreOnly.stderr, /install/);
});

test('help and version short-circuit sequentially', () => {
  assert.equal(cli(['--version', '--help']).stdout, cli(['--version']).stdout);
  const shortHelp = cli(['-h', '--version']).stdout;
  assert.match(shortHelp, /^A Mihomo TUI and management client/);
  assert.match(shortHelp, /Usage: clashtui \[OPTIONS\] \[COMMAND\]/);
  assert.match(cli(['profile', 'list', '--help', '--bogus']).stdout, /Usage: clashtui profile list/);
  assert.equal(cli(['profile', 'list', '--bogus', '--help']).status, 2);
});

test('short-option clusters behave like clap', () => {
  assert.match(cli(['-vh']).stdout, /Usage: clashtui \[OPTIONS\] \[COMMAND\]/);

  assert.equal(
    errorFor(['profile', 'list', '-vv']),
    [
      "error: unexpected argument '-v' found",
      '',
      'Usage: clashtui profile list [OPTIONS]',
      '',
      "For more information, try '--help'.",
      '',
    ].join('\n'),
  );

  assert.equal(errorFor(['profile', '-V']).split('\n')[0], "error: unexpected argument '-V' found");
});

test('unknown subcommands at non-top levels use that level usage', () => {
  assert.equal(
    errorFor(['mode', 'bogus']),
    [
      "error: unrecognized subcommand 'bogus'",
      '',
      'Usage: clashtui mode [OPTIONS] [COMMAND]',
      '',
      "For more information, try '--help'.",
      '',
    ].join('\n'),
  );
});
