#!/usr/bin/env node
/**
 * Child used by the lock tests to exercise the inherited-lock protocol.
 *
 * Run under a parent that holds fd 9 and sets CLASHTUI_LOCK_HELD=1 /
 * CLASHTUI_LOCK_PATH, or directly to simulate a forged environment.
 */

import { acquireConfigLock } from '../../dist/index.js';

const target = process.argv[2];
if (target === undefined) {
  console.error('usage: lock-child.mjs <live-config>');
  process.exit(2);
}

try {
  const lock = await acquireConfigLock(target, {
    timeoutMs: 1000,
    ...(process.env.CLASHTUI_TEST_FLOCK === undefined
      ? {}
      : { lockUtility: process.env.CLASHTUI_TEST_FLOCK }),
  });
  process.stdout.write(
    `OK ${lock.owned ? 'owned' : 'inherited'} ${lock.path} initial=${lock.initialLive === undefined ? 'none' : lock.initialLive.toString('utf8')}\n`,
  );
  lock.release();
} catch (error) {
  process.stderr.write(
    `${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}\n`,
  );
  process.exitCode = 3;
}
