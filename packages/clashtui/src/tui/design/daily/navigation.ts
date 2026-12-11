/**
 * Chinese navigation and action descriptors for the daily dashboard
 * (`optimize-tui-daily-experience`, task 1.1).
 *
 * Action ids stay the IPC verbs — the same registry ids the shortcut, command
 * search and button paths already share. Only the label is translated, so a
 * reviewer can trace every visible button back to exactly one action.
 */

import type { NavigationItem } from '../primitives.js';
import type { ActionItem } from '../controls.js';
import { actionLabel, L } from './labels.js';

export type DailyPageId = 'overview' | 'proxies' | 'profiles' | 'connections' | 'logs' | 'activity' | 'system';

export type DailyAction = ActionItem;

const PAGE_ORDER: readonly { readonly id: DailyPageId; readonly index: number; readonly label: string }[] = [
  { id: 'overview', index: 1, label: L.pages.overview },
  { id: 'proxies', index: 2, label: L.pages.proxies },
  { id: 'profiles', index: 3, label: L.pages.profiles },
  { id: 'connections', index: 4, label: L.pages.connections },
  { id: 'logs', index: 5, label: L.pages.logs },
  { id: 'activity', index: 6, label: L.pages.activity },
  { id: 'system', index: 7, label: L.pages.system },
];

/** Seven pages, same order and digit routing as the approved shell. */
export function dailyNavigation(
  disabled: Readonly<Record<string, string>> = {},
): NavigationItem[] {
  return PAGE_ORDER.map((page) => {
    const reason = disabled[page.id];
    return {
      id: page.id,
      label: page.label,
      index: page.index,
      ...(reason === undefined ? {} : { disabledReason: reason }),
    };
  });
}

interface ActionSpec {
  readonly id: string;
  readonly accelerator: string;
  readonly enabled?: boolean;
  readonly disabledReason?: string | null;
}

const ACTIONS: Readonly<Record<DailyPageId, readonly ActionSpec[]>> = {
  overview: [
    { id: 'overview.check-exit', accelerator: 'e' },
    { id: 'overview.open-proxies', accelerator: '2' },
    { id: 'overview.refresh', accelerator: 'r' },
    { id: 'overview.switch', accelerator: 'p' },
    { id: 'overview.details', accelerator: 'i' },
    { id: 'overview.help', accelerator: '?' },
  ],
  proxies: [
    { id: 'proxies.select-node', accelerator: '↵' },
    { id: 'proxies.test-group', accelerator: 't' },
    { id: 'proxies.search', accelerator: '/' },
    { id: 'proxies.sort', accelerator: 's' },
    { id: 'proxies.details', accelerator: 'i' },
    { id: 'proxies.help', accelerator: '?' },
  ],
  profiles: [
    { id: 'profile.use', accelerator: '↵' },
    { id: 'profile.add-subscription', accelerator: 'a' },
    { id: 'profile.refresh', accelerator: 'r' },
    { id: 'profile.edit-schedule', accelerator: 's' },
    { id: 'profile.details', accelerator: 'i' },
    { id: 'profile.help', accelerator: '?' },
  ],
  connections: [
    { id: 'connections.detail', accelerator: '↵' },
    { id: 'connections.filter', accelerator: '/' },
    { id: 'connections.close', accelerator: 'x' },
    { id: 'connections.close-all', accelerator: 'X' },
    { id: 'connections.help', accelerator: '?' },
  ],
  logs: [
    { id: 'logs.pause', accelerator: ' ' },
    { id: 'logs.filter', accelerator: '/' },
    { id: 'logs.clear', accelerator: 'c' },
    { id: 'logs.level', accelerator: 'l' },
    { id: 'logs.help', accelerator: '?' },
  ],
  activity: [
    { id: 'activity.detail', accelerator: '↵' },
    { id: 'activity.filter', accelerator: 'f' },
    { id: 'activity.next-page', accelerator: 'n' },
    { id: 'activity.prev-page', accelerator: 'p' },
    { id: 'activity.cancel', accelerator: 'c' },
    { id: 'activity.help', accelerator: '?' },
  ],
  system: [
    { id: 'system.mode', accelerator: 'm' },
    { id: 'system.save', accelerator: '↵' },
    { id: 'system.restart', accelerator: 'R' },
    { id: 'system.stop', accelerator: 'X' },
    { id: 'system.update', accelerator: 'U' },
    { id: 'system.rollback', accelerator: 'B' },
    { id: 'system.help', accelerator: '?' },
  ],
};

/**
 * Build the visible action list for a page. `overrides` carries the disabled
 * state a page computed from capabilities, so the tests and the frame see the
 * same reason text the production wiring will pass in.
 */
export function dailyActions(
  page: 'overview' | 'proxies' | 'profiles',
  overrides: Readonly<
    Record<string, { readonly enabled: boolean; readonly disabledReason: string | null }>
  > = {},
): ActionItem[] {
  return ACTIONS[page].map((spec) => {
    const override = overrides[spec.id];
    const enabled = override?.enabled ?? spec.enabled ?? true;
    const disabledReason = override?.disabledReason ?? spec.disabledReason ?? null;
    return {
      id: spec.id,
      label: actionLabel(spec.id, spec.id),
      accelerator: spec.accelerator,
      enabled,
      disabledReason: enabled ? null : (disabledReason ?? '暂不可用'),
    };
  });
}
