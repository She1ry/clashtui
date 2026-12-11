/**
 * PTY fixture for the production shell (task 5.6).
 *
 * Renders `ProductionApp` with a fixed in-process IPC fake inside a real PTY,
 * so the PTY tour can assert the real frame, resize handling and clean exit
 * without a daemon, a socket or a public request.
 */

import React from 'react';
import { render, useApp, useInput } from 'ink';

import { ProductionApp } from '../../dist/index.js';
import { fixedIpcClient, FIXED_NOW } from './tui-fixture.mjs';

const NOW = FIXED_NOW;
const PROFILE = 'prof_111111111111111111111111';
const GEN = 'gen_aaaaaaaaaaaaaaaaaaaaaaaa';

const NAME = process.env['CLASHTUI_FIXTURE_NAME'] ?? 'alpha';

const client = fixedIpcClient({
  status: {
    instance: { endpoints: { mixedPort: 7890 }, backend: 'systemd', services: { manager: 'm', core: 'c' } },
    state: { revision: 4, activeProfileId: PROFILE, activeGenerationId: GEN, updatedAt: NOW },
    profiles: [{ profileId: PROFILE, name: NAME, apply: 'applied', savedGenerationId: GEN }],
    daemon: { pendingOperations: 0, runningOperations: 0 },
    recovery: { blocked: false, reason: null },
  },
  routes: {
    'GET /v1/app/mode': { mode: 'rule' },
    'GET /v1/app/connections': { connections: [] },
    'GET /v1/app/profiles': [{ profileId: PROFILE, name: NAME }],
    [`GET /v1/app/profiles/${PROFILE}`]: {
      profileId: PROFILE,
      name: NAME,
      sourceKind: 'url',
      sourceRevision: 4,
      saved: { generationId: GEN, revision: 3 },
      active: 'applied',
      overrideKind: 'script',
      schedule: { enabled: true, intervalSeconds: 21600, nextDueAt: NOW },
      metadata: { quota: { usedBytes: 1024, totalBytes: 2048, expiresAt: NOW } },
    },
    [`GET /v1/app/profiles/${PROFILE}/activation-plan`]: {
      effect: 'reload',
      reasons: [{ code: 'unchanged', message: 'nothing visible changes' }],
      impacts: [],
      coreState: 'running',
      current: { mode: 'rule', mixedPort: 7890, tun: false },
      targetGenerationId: GEN,
      expectedRevision: 4,
    },
    'GET /v1/app/proxies': {
      proxies: { PROXY: { type: 'Selector', now: 'A', all: ['A', 'B'] } },
    },
    'POST /v1/app/proxies/test': {
      operationId: 'op_0123456789abcdef01234567',
      state: 'accepted',
      profileId: PROFILE,
      generationId: GEN,
      group: 'PROXY',
      acceptedAt: NOW,
    },
    'GET /v1/operations?limit=100': { operations: [] },
  },
});

function Harness() {
  const { exit } = useApp();
  useInput((input) => {
    if (input === 'q') exit();
  });
  return React.createElement(ProductionApp, {
    client,
    now: () => new Date(NOW),
    onQuit: () => exit(),
  });
}

process.stdout.write('\x1b[?1049h\x1b[?25l');
const restore = () => {
  process.stdout.write('\x1b[?1049l\x1b[?25h');
};
process.on('SIGINT', () => {
  restore();
  process.exit(130);
});
process.on('SIGTERM', () => {
  restore();
  process.exit(143);
});
const instance = render(React.createElement(Harness), { exitOnCtrlC: false });
instance.waitUntilExit().then(() => {
  restore();
  process.exit(0);
});
