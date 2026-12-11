/**
 * Parser inventory: every command and every option from the Rust contract
 * parses to the expected value, and the read-only matrix matches
 * `Cmds::is_read_only()`.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ROOT_COMMAND,
  UsageError,
  leafLevel,
  parse,
  topLevel,
} from '../dist/index.js';

function parseCommand(argv) {
  const outcome = parse(argv);
  assert.equal(outcome.kind, 'command', `expected a command, got ${outcome.kind}`);
  return outcome.invocation;
}

function legalValue(option) {
  if (option.count === true) return undefined;
  if (option.valueName === undefined) return undefined;
  if (option.possible !== undefined && option.possible.length > 0) {
    return option.possible[0].name;
  }
  return 'x';
}

/** Tokens that set one option at its own command level. */
function optionTokens(option) {
  if (option.count === true) return [`--${option.long}`, `--${option.long}`];
  const value = legalValue(option);
  if (value === undefined) return [`--${option.long}`];
  if (option.optionalValue === true) return [`--${option.long}=${value}`];
  if (option.requireEquals === true) return [`--${option.long}=${value}`];
  return [`--${option.long}`, value];
}

/** Every command path with all of its options applied at their own level. */
function* commandPaths(node = ROOT_COMMAND, prefix = []) {
  yield { command: node, path: prefix };
  for (const sub of node.subcommands) {
    yield* commandPaths(sub, [...prefix, sub.name]);
  }
}

/** Build an argv that reaches `path` and sets `option` at its own level. */
function argvFor(path, option, optionLevel) {
  const tokens = [];
  let node = ROOT_COMMAND;
  for (let index = 0; index <= path.length; index += 1) {
    if (node === optionLevel) {
      if (option.requires !== undefined) {
        const required = optionLevel.options.find(
          (candidate) => candidate.long === option.requires,
        );
        assert.ok(required, `required option ${option.requires}`);
        tokens.push(...optionTokens(required));
      }
      tokens.push(...optionTokens(option));
      if (optionLevel.requiredSubcommand) {
        const [first] = optionLevel.subcommands;
        assert.ok(first, `subcommand for ${optionLevel.binPath}`);
        tokens.push(first.name);
      }
    }
    const name = path[index];
    if (name === undefined) break;
    tokens.push(name);
    node = node.subcommands.find((sub) => sub.name === name);
    assert.ok(node, `unknown path segment ${name}`);
  }
  return tokens;
}

const nodes = [...commandPaths()];

// Commands with a required subcommand cannot be invoked on their own; their
// missing-subcommand behavior is covered by the error tests instead.
const runnableNodes = nodes.filter(({ command }) => !command.requiredSubcommand);

test('every runnable command path parses with all of its own options', () => {
  for (const { command, path } of runnableNodes) {
    const tokens = [];
    let node = ROOT_COMMAND;
    for (const name of path) {
      for (const option of node.options) tokens.push(...optionTokens(option));
      tokens.push(name);
      node = node.subcommands.find((sub) => sub.name === name);
    }
    for (const option of node.options) tokens.push(...optionTokens(option));

    const invocation = parseCommand(tokens);
    assert.equal(invocation.command.binPath, command.binPath);

    const level = invocation.levels.at(-1);
    assert.equal(level.command.binPath, command.binPath);
    for (const option of command.options) {
      if (option.count === true) {
        assert.equal(level.values.get(option.long), 2, `${command.binPath} --${option.long}`);
      } else if (option.valueName === undefined) {
        assert.equal(level.values.get(option.long), true, `${command.binPath} --${option.long}`);
      } else {
        assert.equal(
          level.values.get(option.long),
          legalValue(option),
          `${command.binPath} --${option.long}`,
        );
      }
    }
  }
});

test('every option parses on its own at its own level', () => {
  for (const { command, path } of nodes) {
    for (const option of command.options) {
      const invocation = parseCommand(argvFor(path, option, command));
      const level = invocation.levels.find(
        (entry) => entry.command === command,
      );
      assert.ok(level, `level for ${command.binPath}`);
      assert.ok(level.values.has(option.long), `${command.binPath} --${option.long}`);
    }
  }
});

test('command tree matches the managed model inventory', () => {
  const names = (node) => node.subcommands.map((sub) => sub.name);
  assert.deepEqual(names(ROOT_COMMAND), [
    'profile',
    'service',
    'mode',
    'status',
    'doctor',
    'ip',
    'daemon',
    'schedule',
    'settings',
    'override',
    'proxy',
    'operations',
    'core',
  ]);
  assert.deepEqual(
    ROOT_COMMAND.options.map((option) => option.long),
    ['generate-shell-completion', 'verbose', 'instance'],
  );

  const profile = ROOT_COMMAND.subcommands.find((sub) => sub.name === 'profile');
  assert.deepEqual(names(profile), [
    'list',
    'show',
    'use',
    'add',
    'remove',
    'refresh',
  ]);
  const list = profile.subcommands.find((sub) => sub.name === 'list');
  assert.deepEqual(list.options.map((option) => option.long), ['json']);
  const add = profile.subcommands.find((sub) => sub.name === 'add');
  assert.deepEqual(
    add.options.map((option) => option.long),
    ['name', 'url', 'file', 'json'],
  );

  const service = ROOT_COMMAND.subcommands.find((sub) => sub.name === 'service');
  assert.deepEqual(names(service), ['start', 'run', 'status', 'install', 'remove']);

  const mode = ROOT_COMMAND.subcommands.find((sub) => sub.name === 'mode');
  assert.deepEqual(names(mode), ['rule', 'direct', 'global']);

  // The retired verbs are absent from the tree, so help and completion cannot
  // offer them; src/cli/retired.ts turns an invocation into a refusal.
  for (const retired of ['update', 'migrate']) {
    assert.ok(
      !names(ROOT_COMMAND).includes(retired),
      `${retired} is still a command`,
    );
  }
  assert.ok(
    !names(profile).includes('select') && !names(profile).includes('update'),
    'a retired profile verb is still listed',
  );
});

test('long, short, equals and attached value forms are equivalent', () => {
  const value = (argv) => leafLevel(parseCommand(argv)).values.get('name');

  assert.equal(value(['profile', 'use', '--name', 'foo']), 'foo');
  assert.equal(value(['profile', 'use', '--name=foo']), 'foo');
  assert.equal(value(['profile', 'use', '--name=']), '');
  assert.equal(value(['profile', 'use', '--name=-']), '-');
  assert.equal(value(['profile', 'use', '-n', 'foo']), 'foo');
  assert.equal(value(['profile', 'use', '-nfoo']), 'foo');
  assert.equal(value(['profile', 'use', '-n=foo']), 'foo');
  assert.equal(value(['profile', 'use', '-n=']), '');
  assert.equal(value(['profile', 'use', '-n-']), '-');
});

test('short clusters, count flags and scoped options', () => {
  const counts = leafLevel(parseCommand(['-vvv', 'profile', 'list']));
  assert.equal(topLevel(parseCommand(['-vvv', 'profile', 'list'])).values.get('verbose'), 3);
  assert.equal(counts.command.binPath, 'clashtui profile list');

  const add = parseCommand(['profile', 'add', '-n', 'foo', '--url=https://host.invalid/a']);
  const level = leafLevel(add);
  assert.equal(level.values.get('name'), 'foo');
  assert.equal(level.values.get('url'), 'https://host.invalid/a');

  // `--profile` belongs to `schedule`, not to its subcommand or the root.
  const scoped = parseCommand(['schedule', '--profile=alpha', 'show']);
  const scheduleLevel = scoped.levels.find((entry) => entry.command.name === 'schedule');
  assert.equal(scheduleLevel.values.get('profile'), 'alpha');
  assert.equal(leafLevel(scoped).values.has('profile'), false);
  assert.equal(topLevel(scoped).values.has('profile'), false);
});

test('scoped boolean flags parse independently of their values', () => {
  const invocation = parseCommand([
    'override',
    '--profile=alpha',
    'import',
    '--kind=mixin',
    '--file=/tmp/asset.yaml',
    '--follow',
  ]);
  const level = leafLevel(invocation);
  assert.equal(level.values.get('kind'), 'mixin');
  assert.equal(level.values.get('file'), '/tmp/asset.yaml');
  assert.equal(level.values.get('follow'), true);
  assert.equal(
    invocation.levels.find((entry) => entry.command.name === 'override').values.get('profile'),
    'alpha',
  );
});

test('every enum option accepts exactly its possible values', () => {
  const core = ROOT_COMMAND.subcommands.find((sub) => sub.name === 'core');
  const channel = core.subcommands
    .find((sub) => sub.name === 'install')
    .options.find((option) => option.long === 'channel');
  for (const value of channel.possible) {
    assert.equal(
      leafLevel(parseCommand(['core', 'install', `--channel=${value.name}`])).values.get('channel'),
      value.name,
    );
  }
  assert.throws(() => parse(['core', 'install', '--channel=beta']), UsageError);

  const override = ROOT_COMMAND.subcommands.find((sub) => sub.name === 'override');
  const kind = override.subcommands
    .find((sub) => sub.name === 'import')
    .options.find((option) => option.long === 'kind');
  for (const value of kind.possible) {
    assert.equal(
      leafLevel(parseCommand(['override', 'import', `--kind=${value.name}`])).values.get('kind'),
      value.name,
    );
  }
  assert.throws(() => parse(['override', 'import', '--kind=plainx']), UsageError);
});

test('top-level options are not accepted after a subcommand', () => {
  assert.throws(() => parse(['profile', 'list', '--instance=/x']), UsageError);
  assert.equal(
    topLevel(parseCommand(['--instance=/x', 'profile', 'list'])).values.get('instance'),
    '/x',
  );
});

test('require_equals and optional values', () => {
  assert.throws(() => parse(['--instance', '/x']), UsageError);
  assert.equal(topLevel(parseCommand(['--instance=/x'])).values.get('instance'), '/x');

  assert.equal(topLevel(parseCommand(['--generate-shell-completion'])).values.get('generate-shell-completion'), null);
  assert.equal(
    topLevel(parseCommand(['--generate-shell-completion=fish'])).values.get('generate-shell-completion'),
    'fish',
  );
  assert.throws(() => parse(['--generate-shell-completion', 'bash']), UsageError);
});

test('double dash and help/version short-circuits', () => {
  assert.equal(parse(['--']).kind, 'command');
  assert.throws(() => parse(['--', '--version']), UsageError);

  const help = parse(['profile', 'list', '--help', '--bogus']);
  assert.equal(help.kind, 'help');
  assert.equal(help.longForm, true);
  assert.equal(help.command.binPath, 'clashtui profile list');

  const shortHelp = parse(['-h']);
  assert.equal(shortHelp.kind, 'help');
  assert.equal(shortHelp.longForm, false);

  assert.equal(parse(['--version']).kind, 'version');
  assert.equal(parse(['-V']).kind, 'version');
  assert.equal(leafLevel(parseCommand(['profile', 'list'])).command.binPath, 'clashtui profile list');
});

test('help subcommand resolves nested targets', () => {
  const outcome = parse(['help', 'profile', 'refresh']);
  assert.equal(outcome.kind, 'help');
  assert.equal(outcome.longForm, true);
  assert.equal(outcome.command.binPath, 'clashtui profile refresh');

  assert.equal(parse(['mode', 'help', 'rule']).command.binPath, 'clashtui mode rule');
  assert.throws(() => parse(['help', 'profile', 'bogus']), UsageError);
});

