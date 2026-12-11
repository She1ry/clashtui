/**
 * v2 command families in the CLI model/parser (task 9.1).
 */

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  COMPLETION_TREE,
  generateCompletion,
  parse,
  renderHelp,
  ROOT_COMMAND,
} from '../dist/index.js';
import { cli } from './helpers.mjs';

const V2 = [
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
];

test('root help advertises the v2 command families', () => {
  const help = renderHelp(ROOT_COMMAND, true);
  for (const name of V2) {
    assert.match(help, new RegExp(`^  ${name}\\b`, 'm'), name);
  }
  assert.match(help, /--instance=<DIR>/);
  const statusHelp = renderHelp(
    ROOT_COMMAND.subcommands.find((sub) => sub.name === 'status'),
    true,
  );
  assert.match(statusHelp, /schema-v1 JSON envelope/);
});

test('v2 commands parse into stable action identifiers', () => {
  const cases = [
    [['status'], 'v2.status'],
    [['doctor', '--network'], 'v2.doctor'],
    [['schedule', 'set', '--interval', '600'], 'v2.schedule.set'],
    [['settings', 'set', '--key', 'mode', '--value', 'global'], 'v2.settings.set'],
    [['override', 'preview', '--run-script'], 'v2.override.preview'],
    [['override', 'import', '--kind', 'script', '--file', '/tmp/x.mjs', '--follow'], 'v2.override.import'],
    [['override', 'follow', '--file', '/tmp/x.mjs'], 'v2.override.follow'],
    [['override', 'unfollow'], 'v2.override.unfollow'],
    [['proxy', 'select', '--group', 'PROXY', '--node', 'n1'], 'v2.proxy.select'],
    [['operations', 'wait', '--id', `op_${'a'.repeat(16)}_${'b'.repeat(24)}`], 'v2.operations.wait'],
    [['core', 'install', '--channel', 'stable'], 'v2.core.install'],
    [['profile', 'refresh', '--name', 'alpha', '--no-wait'], 'v2.profile.refresh'],
    [['service', 'status'], 'v2.service.status'],
    [['service', 'run'], 'v2.service.run'],
  ];
  for (const [args, action] of cases) {
    const outcome = parse(args);
    assert.equal('invocation' in outcome, true, args.join(' '));
    assert.equal(outcome.invocation.command.action, action);
  }
  const schedule = parse(['schedule', 'set', '--interval', '600']);
  assert.equal(schedule.invocation.levels.at(-1).values.get('interval'), '600');
  const settings = parse([
    '--instance=/srv/a',
    'settings',
    'set',
    '--key',
    'mode',
    '--value',
    'global',
  ]);
  assert.equal(settings.invocation.levels[0].values.get('instance'), '/srv/a');
});

test('v2 argument errors and dispatch happen before legacy initialization', () => {
  const missing = join(
    mkdtempSync(join(tmpdir(), 'clashtui-v2-parent-')),
    'config',
  );
  const result = cli(['status', '--bogus'], {
    CLASHTUI_CONFIG_DIR: missing,
  });
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /unexpected argument '--bogus'/);
  assert.equal(existsSync(missing), false);

  const dispatched = cli(['status'], { CLASHTUI_CONFIG_DIR: missing });
  assert.equal(dispatched.status, 2);
  assert.match(dispatched.stderr, /needs --instance/);
  assert.equal(
    existsSync(missing),
    false,
    'a v2 command never initializes the legacy config/data tree',
  );
});

test('completion includes the v2 families and the instance option', () => {
  const script = generateCompletion('bash', COMPLETION_TREE);
  for (const name of ['status', 'schedule', 'operations', 'instance']) {
    assert.match(script, new RegExp(name), name);
  }
});
