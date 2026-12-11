/**
 * TUI startup/shutdown lifecycle and seven-page tour (tasks 5.1/5.6).
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { isolatedProcessEnv } from './helpers.mjs';

import {
  TERMINAL_SEQUENCES,
  TerminalLifecycle,
} from '../dist/index.js';

const script = fileURLToPath(new URL('./tui-pty.py', import.meta.url));

test('PTY lifecycle: seven-page tour, v2 fixture, resize and signals', (t) => {
  const result = spawnSync('python3', [script], {
    encoding: 'utf8',
    timeout: 60_000,
    // The tour scrubs its own children too; the parent must not hand it a
    // production instance or a proxy in the first place.
    env: isolatedProcessEnv({ TZ: 'UTC', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' }),
  });
  if (result.error !== undefined) {
    t.skip(`python3/PTY unavailable: ${result.error.message}`);
    return;
  }
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /quit restores terminal modes/);
  assert.match(result.stdout, /live entry paints a first frame/);
  assert.match(result.stdout, /SIGTERM restores terminal modes/);
  assert.match(result.stdout, /SIGTERM exits with 143/);
  // The tour grows as the shell grows; the count must match itself.
  assert.match(result.stdout, /(\d+)\/\1 checks passed/);
  assert.match(result.stdout, /v2 three layouts render/);
  assert.match(result.stdout, /v2 modal keeps its draft after Esc/);
  assert.match(result.stdout, /v2 offline snapshot reconnects/);
});

test('lifecycle restores once and calls instance cleanup', () => {
  const writes = [];
  let cleaned = 0;
  const handlers = new Map();
  const lifecycle = new TerminalLifecycle({
    write: (text) => writes.push(text),
    exit: () => {
      throw new Error('exit called');
    },
    onSignal: (signal, handler) => handlers.set(signal, handler),
    offSignal: (signal) => handlers.delete(signal),
    onExit: () => {},
    offExit: () => {},
  });
  lifecycle.enter();
  lifecycle.attach({ cleanup: () => { cleaned += 1; } });
  lifecycle.installSignals();
  lifecycle.restore();
  lifecycle.restore();
  lifecycle.dispose();
  assert.equal(cleaned, 1);
  assert.deepEqual(writes, [
    TERMINAL_SEQUENCES.altScreenOn,
    TERMINAL_SEQUENCES.cursorShow + TERMINAL_SEQUENCES.altScreenOff,
  ]);
  assert.equal(handlers.size, 0);
});

test('a cleanup failure still restores the terminal exactly once', () => {
  const writes = [];
  const lifecycle = new TerminalLifecycle({
    write: (text) => writes.push(text),
    exit: () => {
      throw new Error('exit called');
    },
    onSignal: () => {},
    offSignal: () => {},
    onExit: () => {},
    offExit: () => {},
  });
  lifecycle.enter();
  lifecycle.attach({
    cleanup: () => {
      throw new Error('unmount failed');
    },
  });
  lifecycle.restore();
  lifecycle.restore();
  assert.deepEqual(writes, [
    TERMINAL_SEQUENCES.altScreenOn,
    TERMINAL_SEQUENCES.cursorShow + TERMINAL_SEQUENCES.altScreenOff,
  ]);
});

test('a signal restores the terminal once before exiting with its code', () => {
  const writes = [];
  const handlers = new Map();
  const exits = [];
  const lifecycle = new TerminalLifecycle({
    write: (text) => writes.push(text),
    exit: (code) => {
      exits.push(code);
      return undefined;
    },
    onSignal: (signal, handler) => handlers.set(signal, handler),
    offSignal: (signal) => handlers.delete(signal),
    onExit: () => {},
    offExit: () => {},
  });
  lifecycle.enter();
  lifecycle.installSignals();
  handlers.get('SIGINT')();
  handlers.get('SIGTERM')();
  assert.deepEqual(exits, [130, 143]);
  assert.deepEqual(writes, [
    TERMINAL_SEQUENCES.altScreenOn,
    TERMINAL_SEQUENCES.cursorShow + TERMINAL_SEQUENCES.altScreenOff,
  ]);
});
