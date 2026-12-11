/**
 * Shell completion parity (migration task 4.1).
 */

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  COMPLETION_SHELLS,
  COMPLETION_TREE,
  detectCompletionShell,
  generateCompletion,
} from '../dist/index.js';
import { cli } from './helpers.mjs';

test('completion scripts cover the managed command families', () => {
  for (const shell of COMPLETION_SHELLS) {
    const script = generateCompletion(shell, COMPLETION_TREE);
    assert.match(script, /profile/, shell);
    assert.match(script, /status/, shell);
    assert.match(script, /operations/, shell);
    assert.match(script, /instance/, shell);
  }
});

test('explicit --generate-shell-completion prints Target Shell and succeeds', () => {
  for (const shell of COMPLETION_SHELLS) {
    const result = cli([`--generate-shell-completion=${shell}`]);
    assert.equal(result.status, 0, shell);
    assert.equal(
      result.stdout,
      generateCompletion(shell, COMPLETION_TREE),
      shell,
    );
    assert.equal(
      result.stderr,
      `Target Shell is ${shell}\ngenerate completion success`,
    );
  }
});

test('detects bash from SHELL before initialising anything', () => {
  const missing = join(
    mkdtempSync(join(tmpdir(), 'clashtui-completion-parent-')),
    'missing',
  );
  const result = cli(['--generate-shell-completion'], {
    SHELL: '/bin/bash',
    CLASHTUI_CONFIG_DIR: missing,
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, generateCompletion('bash', COMPLETION_TREE));
  assert.equal(
    result.stderr,
    'Detected Shell is bash\ngenerate completion success',
  );
  assert.equal(existsSync(missing), false);
});

test('an undetectable shell prints the three hints and still exits 0', () => {
  const result = cli(['--generate-shell-completion'], { SHELL: '' });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
  assert.equal(
    result.stderr,
    [
      'Unable to determine which shell you are running',
      'Try use --generate-shell-completion=<your shell> to specify',
      "run 'clashtui --help' to get possible values",
      'generate completion success',
    ].join('\n'),
  );
});

test('detectCompletionShell mirrors clap_complete from_env', () => {
  assert.equal(detectCompletionShell({ SHELL: '/bin/bash' }, 'linux'), 'bash');
  assert.equal(detectCompletionShell({ SHELL: '/usr/bin/zsh' }, 'linux'), 'zsh');
  assert.equal(
    detectCompletionShell({ SHELL: '/opt/powershell' }, 'linux'),
    'powershell',
  );
  assert.equal(
    detectCompletionShell({ SHELL: '/bin/powershell_ise' }, 'linux'),
    'powershell',
  );
  assert.equal(detectCompletionShell({ SHELL: '/bin/pwsh' }, 'linux'), undefined);
  assert.equal(detectCompletionShell({}, 'linux'), undefined);
  assert.equal(detectCompletionShell({}, 'win32'), 'powershell');
});
