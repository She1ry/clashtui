/**
 * Fixed-data scenarios for the three prototypes (tasks 2.4 and 2.6).
 *
 * One place builds every preview/golden frame so the test, the PTY preview
 * pipeline and the review document cannot disagree about what was rendered.
 * Nothing here touches a backend: a scenario is a view model plus the action
 * descriptors projected from the real registry.
 */

import * as React from 'react';

import {
  ActivityScreen,
  ConnectionsScreen,
  LogsScreen,
  OverviewScreen,
  ProfilesScreen,
  ProxiesScreen,
  SystemScreen,
  TokenProvider,
  frameLayout,
  resolveTokens,
} from '../../dist/index.js';
import {
  NAVIGATION,
  activityModel,
  connectionsModel,
  logsModel,
  overviewModel,
  pageActions,
  profilesModel,
  proxiesModel,
  systemModel,
} from './tui-fixture.mjs';

const h = React.createElement;

export const SIZES = [
  { name: '120x36', columns: 120, rows: 36 },
  { name: '80x24', columns: 80, rows: 24 },
  { name: '60x18', columns: 60, rows: 18 },
];

export const PAGE_IDS = ['overview', 'proxies', 'profiles', 'connections', 'logs', 'activity', 'system'];

/**
 * The three pages that carry the full state matrix (normal/states/blocked/
 * disabled/nocolor at three sizes). The other four get one 120×36 colored
 * baseline each: enough to prove the palette reaches their text without
 * doubling the artifact set.
 */
export const BASELINE_PAGES = ['overview', 'proxies', 'profiles'];
export const EXTENSION_PAGES = ['connections', 'logs', 'activity', 'system'];

const SCREENS = {
  overview: OverviewScreen,
  proxies: ProxiesScreen,
  profiles: ProfilesScreen,
  connections: ConnectionsScreen,
  logs: LogsScreen,
  activity: ActivityScreen,
  system: SystemScreen,
};

function actions(page, focusedActionId) {
  return pageActions(page, focusedActionId);
}

/** Banner + feedback per variant; `null` means the region is not reserved. */
function chrome(variant) {
  switch (variant) {
    case 'blocked':
      return {
        banner: { tone: 'danger', text: 'core is stopped: node tests and profile switches are blocked', actionHint: 'System' },
        feedback: { tone: 'danger', text: 'last action failed: daemon offline' },
      };
    case 'states':
      return {
        banner: { tone: 'warning', text: 'core is restarting; node tests are paused' },
        feedback: { tone: 'warning', text: 'results are from the previous profile' },
      };
    default:
      return {
        banner: null,
        feedback: { tone: 'success', text: 'profile refreshed' },
      };
  }
}

function scenarioModel(page, variant) {
  if (variant === 'blocked') {
    const base = {
      overview: overviewModel({
        daemon: { status: 'offline', pendingOperations: 0 },
        core: { state: 'stopped', version: 'v1.19.29' },
        issues: [
          { id: 'core-down', tone: 'danger', text: 'core stopped: 0 nodes are testable' },
          { id: 'pending-restart', tone: 'warning', text: 'profile beta must be applied at the next start' },
        ],
        activity: [{ kind: 'profile.use', state: 'failed', at: '2026-11-30T11:40:02.000Z' }],
        proxy: {
          group: 'PROXY',
          node: 'Los Angeles 01',
          delayMs: 42,
          testedAt: '2026-11-30T09:00:00.000Z',
          stale: true,
        },
        egress: {
          ip: '198.51.100.7',
          checkedAt: '2026-11-30T09:00:00.000Z',
          stale: true,
          sourcesDisagree: false,
        },
      }),
      proxies: proxiesModel({
        capability: { canTest: false, reason: 'core stopped' },
        error: 'daemon offline',
        round: null,
        nodes: proxiesModel().nodes.map((node) => ({ ...node, status: 'disabled', delayMs: null })),
      }),
      profiles: profilesModel({
        readError: 'daemon offline',
        draft: { intervalSeconds: '21600', saved: false, valid: true, message: null },
      }),
    };
    return base[page];
  }
  if (variant === 'states') {
    const base = {
      overview: overviewModel({
        issues: [
          { id: 'stale', tone: 'warning', text: 'exit IP is older than the active profile' },
          { id: 'quota', tone: 'warning', text: 'quota expires in 31 days' },
        ],
        refresh: { lastAt: '2026-11-30T09:00:00.000Z', nextAt: null, ok: false },
        egress: { ip: '198.51.100.7', checkedAt: '2026-11-30T09:00:00.000Z', stale: true, sourcesDisagree: true },
      }),
      proxies: proxiesModel({
        stale: true,
        error: 'daemon connection closed',
        round: { state: 'testing', scope: 'PROXY', elapsedMs: 4200 },
        nodes: [
          { key: 'PROXY/Los Angeles 01', name: 'Los Angeles 01', delayMs: 42, status: 'ok', checkedAt: '2026-11-30T11:59:58.000Z', stale: true },
          { key: 'PROXY/Los Angeles 02', name: 'Los Angeles 02', delayMs: null, status: 'error', checkedAt: null, stale: false },
          { key: 'PROXY/Tokyo 01', name: 'Tokyo 01', delayMs: null, status: 'testing', checkedAt: null, stale: false },
          { key: 'PROXY/HK 01', name: 'HK 01', delayMs: null, status: 'timeout', checkedAt: null, stale: false },
          { key: 'PROXY/DIRECT', name: 'DIRECT', delayMs: 0, status: 'ok', checkedAt: '2026-11-30T11:59:58.000Z', stale: false },
        ],
      }),
      profiles: profilesModel({
        readError: 'read timed out; showing the last snapshot',
        profiles: profilesModel().profiles.map((row) =>
          row.profileId === 'prof_a' ? { ...row, state: 'saved_pending_start' } : row,
        ),
        draft: { intervalSeconds: '299', saved: false, valid: false, message: 'interval must be at least 300 seconds' },
        detail: {
          ...profilesModel().detail,
          state: 'saved_pending_start',
          activation: {
            effect: 'restart',
            reasons: ['TUN would be enabled', 'mixed port 7890 → 7891', 'old plan, re-read required'],
            targetGenerationId: 'gen_b1',
            expectedRevision: 2,
            stale: true,
          },
          validation: { ok: false, message: 'generation not validated' },
        },
      }),
    };
    return base[page];
  }
  if (variant === 'disabled') {
    const base = {
      overview: overviewModel(),
      proxies: proxiesModel({
        capability: { canTest: false, reason: 'group is not testable' },
        round: null,
        nodes: proxiesModel().nodes.map((node) =>
          node.status === 'testing' || node.status === 'timeout'
            ? { ...node, status: 'untested', delayMs: null, checkedAt: null }
            : node,
        ),
      }),
      profiles: profilesModel({
        draft: null,
        detail: {
          ...profilesModel().detail,
          state: 'saved',
          activation: {
            effect: 'blocked',
            reasons: ['daemon did not advertise activation-plan'],
            targetGenerationId: null,
            expectedRevision: 1,
            stale: false,
          },
        },
      }),
    };
    return base[page];
  }
  return {
    overview: overviewModel(),
    proxies: proxiesModel(),
    profiles: profilesModel(),
    connections: connectionsModel(),
    logs: logsModel(),
    activity: activityModel(),
    system: systemModel(),
  }[page];
}

function actionsForVariant(page, variant) {
  const focused = {
    overview: 'overview.check-exit',
    proxies: 'proxies.test-group',
    profiles: 'profile.use',
    connections: 'connection.close',
    logs: 'logs.pause',
    activity: 'activity.details',
    system: 'system.mode',
  }[page];
  const projected = actions(page, focused);
  if (variant !== 'blocked' && variant !== 'disabled') {
    return { ...projected, buttons: projected.buttons };
  }
  // Re-project the same registry with the actions the variant disables.
  const registry = pageActions(page, focused).registry;
  if (page === 'overview') {
    registry.update('overview.check-exit', { enabled: false, disabledReason: 'daemon offline' });
    registry.update('overview.refresh', { enabled: false, disabledReason: 'daemon offline' });
    registry.update('overview.switch', { enabled: false, disabledReason: 'core stopped' });
  }
  if (page === 'proxies') {
    registry.update('proxies.test-group', { enabled: false, disabledReason: 'core stopped' });
    registry.update('proxies.select-node', { enabled: false, disabledReason: 'core stopped' });
  }
  if (page === 'profiles') {
    registry.update('profile.use', { enabled: false, disabledReason: 'daemon upgrade required' });
    registry.update('profile.save', { enabled: false, disabledReason: 'no valid draft' });
  }
  return { ...projected, buttons: registry.buttons(page, focused) };
}

/**
 * Build the full element for one scenario. `nocolor` swaps the token set so the
 * same frame proves the no-color fallback.
 */
export function scenarioElement(page, columns, rows, variant = 'normal', mutateModel) {
  const color = variant !== 'nocolor';
  const tokens = resolveTokens({
    env: color
      ? { TERM: 'xterm-256color', LANG: 'C.UTF-8' }
      : { NO_COLOR: '1', LANG: 'C.UTF-8' },
    isTty: true,
  });
  const bannerRequested = chrome(variant).banner !== null;
  const feedback = chrome(variant).feedback;
  const layout = frameLayout(columns, rows, {
    banner: bannerRequested,
    feedback: feedback !== null,
  });
  const model = scenarioModel(page, variant === 'nocolor' ? 'normal' : variant);
  // Tests may adjust the fixed data (never the baselines) to exercise a state
  // the committed goldens do not cover.
  if (typeof mutateModel === 'function') mutateModel(model);
  const projected = actionsForVariant(page, variant === 'nocolor' ? 'normal' : variant);
  const common = {
    layout,
    tokens,
    navigation: NAVIGATION,
    focusedNavId: page,
    banner: chrome(variant).banner,
    actions: projected.buttons,
    focusedActionId: projected.focusedId,
    feedback: feedback ?? null,
  };
  const extra =
    page === 'proxies'
      ? { model, focusedNodeKey: 'PROXY/Los Angeles 02' }
      : page === 'profiles'
        ? { model, focusedProfileId: 'prof_a', detailOpen: columns < 120 }
        : { model };
  return {
    element: h(TokenProvider, { tokens }, h(SCREENS[page], { ...common, ...extra })),
    tokens,
    layout,
    model,
  };
}

/** The nine baseline frames plus representative state matrices. */
export function scenarioMatrix() {
  const scenarios = [];
  for (const page of BASELINE_PAGES) {
    for (const size of SIZES) {
      scenarios.push({
        id: `${page}-${size.name}-normal`,
        page,
        columns: size.columns,
        rows: size.rows,
        variant: 'normal',
      });
    }
  }
  // One colored baseline for the four pages that had no preview at all.
  for (const page of EXTENSION_PAGES) {
    scenarios.push({
      id: `${page}-120x36-normal`,
      page,
      columns: 120,
      rows: 36,
      variant: 'normal',
    });
  }
  for (const page of BASELINE_PAGES) {
    scenarios.push({ id: `${page}-120x36-states`, page, columns: 120, rows: 36, variant: 'states' });
    scenarios.push({ id: `${page}-60x18-states`, page, columns: 60, rows: 18, variant: 'states' });
    scenarios.push({ id: `${page}-120x36-blocked`, page, columns: 120, rows: 36, variant: 'blocked' });
    scenarios.push({ id: `${page}-120x36-disabled`, page, columns: 120, rows: 36, variant: 'disabled' });
    scenarios.push({ id: `${page}-80x24-nocolor`, page, columns: 80, rows: 24, variant: 'nocolor' });
  }
  return scenarios;
}
