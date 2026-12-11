/**
 * One action table for the production shell.
 *
 * Every action's label, accelerator, risk tier, feedback mode and page
 * membership live here, and the same string id keys the handler map in
 * `app.ts`. The footer, help, command search, accelerator routing and the
 * button group all read this table through `ActionRegistry`, so no page
 * re-declares its actions.
 */

import type { ActionFeedback, ActionRisk } from '../v2/actions.js';
import type { PageId } from './pages.js';

export interface ActionSpec {
  readonly id: string;
  readonly label: string;
  readonly accelerator: string | null;
  readonly risk: ActionRisk;
  readonly feedback: ActionFeedback;
  readonly pages: readonly PageId[];
}

export const GLOBAL_ACTIONS: readonly ActionSpec[] = [
  { id: 'global.refresh', label: 'Refresh', accelerator: 'r', risk: 'immediate', feedback: 'inline', pages: ['overview', 'proxies', 'profiles', 'connections', 'logs', 'activity', 'system'] },
  { id: 'global.help', label: 'Help', accelerator: '?', risk: 'immediate', feedback: 'inline', pages: ['overview', 'proxies', 'profiles', 'connections', 'logs', 'activity', 'system'] },
  { id: 'global.commands', label: 'Commands', accelerator: 'C-k', risk: 'immediate', feedback: 'inline', pages: ['overview', 'proxies', 'profiles', 'connections', 'logs', 'activity', 'system'] },
  { id: 'global.quit', label: 'Quit', accelerator: 'q', risk: 'immediate', feedback: 'inline', pages: ['overview', 'proxies', 'profiles', 'connections', 'logs', 'activity', 'system'] },
];

export const PAGE_ACTIONS: readonly ActionSpec[] = [
  // Overview
  { id: 'overview.check-exit', label: 'Check exit IP', accelerator: 'e', risk: 'immediate', feedback: 'inline', pages: ['overview'] },
  { id: 'overview.open-proxies', label: 'Open Proxies', accelerator: 'p', risk: 'immediate', feedback: 'inline', pages: ['overview'] },
  { id: 'overview.refresh', label: 'Refresh profile', accelerator: 'f', risk: 'immediate', feedback: 'inline', pages: ['overview'] },
  { id: 'overview.switch', label: 'Switch profile', accelerator: 'S', risk: 'impact-aware', feedback: 'details', pages: ['overview'] },
  // Proxies
  { id: 'proxies.test-group', label: 'Test current group', accelerator: 't', risk: 'immediate', feedback: 'inline', pages: ['proxies'] },
  { id: 'proxies.select-node', label: 'Select node', accelerator: 'Enter', risk: 'immediate', feedback: 'inline', pages: ['proxies'] },
  { id: 'proxies.filter', label: 'Filter nodes', accelerator: '/', risk: 'immediate', feedback: 'inline', pages: ['proxies'] },
  { id: 'proxies.next-group', label: 'Next group', accelerator: ']', risk: 'immediate', feedback: 'inline', pages: ['proxies'] },
  { id: 'proxies.sort', label: 'Sort nodes', accelerator: 'o', risk: 'immediate', feedback: 'inline', pages: ['proxies'] },
  // Profiles
  { id: 'profile.use', label: 'Use profile', accelerator: 'u', risk: 'impact-aware', feedback: 'details', pages: ['profiles'] },
  { id: 'profile.add-subscription', label: 'Add subscription', accelerator: 'a', risk: 'immediate', feedback: 'inline', pages: ['profiles'] },
  { id: 'profile.schedule.edit', label: 'Edit interval', accelerator: 'e', risk: 'explicit-save', feedback: 'inline', pages: ['profiles'] },
  { id: 'profile.save', label: 'Save schedule', accelerator: 'Enter', risk: 'explicit-save', feedback: 'inline', pages: ['profiles'] },
  { id: 'profile.refresh', label: 'Refresh profile', accelerator: 'f', risk: 'immediate', feedback: 'inline', pages: ['profiles'] },
  { id: 'profile.override.import', label: 'Import script', accelerator: 'i', risk: 'immediate', feedback: 'inline', pages: ['profiles'] },
  { id: 'profile.override.bind', label: 'Bind asset', accelerator: 's', risk: 'immediate', feedback: 'inline', pages: ['profiles'] },
  { id: 'profile.override.disable', label: 'Disable override', accelerator: 'd', risk: 'immediate', feedback: 'inline', pages: ['profiles'] },
  { id: 'profile.override.preview', label: 'Preview override', accelerator: 'v', risk: 'immediate', feedback: 'details', pages: ['profiles'] },
  { id: 'profile.override.follow', label: 'Toggle source follow', accelerator: 'F', risk: 'immediate', feedback: 'inline', pages: ['profiles'] },
  { id: 'profile.remove', label: 'Remove profile', accelerator: 'X', risk: 'destructive', feedback: 'inline', pages: ['profiles'] },
  // Connections
  { id: 'connections.detail', label: 'Connection detail', accelerator: 'Enter', risk: 'immediate', feedback: 'details', pages: ['connections'] },
  { id: 'connections.filter', label: 'Filter connections', accelerator: '/', risk: 'immediate', feedback: 'inline', pages: ['connections'] },
  { id: 'connections.close', label: 'Close connection', accelerator: 'x', risk: 'immediate', feedback: 'inline', pages: ['connections'] },
  { id: 'connections.close-all', label: 'Close all', accelerator: 'X', risk: 'destructive', feedback: 'inline', pages: ['connections'] },
  // Logs
  { id: 'logs.filter', label: 'Filter logs', accelerator: '/', risk: 'immediate', feedback: 'inline', pages: ['logs'] },
  { id: 'logs.pause', label: 'Pause / follow', accelerator: ' ', risk: 'immediate', feedback: 'inline', pages: ['logs'] },
  { id: 'logs.clear', label: 'Clear view', accelerator: 'c', risk: 'immediate', feedback: 'inline', pages: ['logs'] },
  { id: 'logs.level', label: 'Log level', accelerator: 'l', risk: 'immediate', feedback: 'inline', pages: ['logs'] },
  // Activity
  { id: 'activity.filter', label: 'Filter operations', accelerator: 'f', risk: 'immediate', feedback: 'inline', pages: ['activity'] },
  { id: 'activity.detail', label: 'Operation detail', accelerator: 'Enter', risk: 'immediate', feedback: 'details', pages: ['activity'] },
  { id: 'activity.cancel', label: 'Cancel operation', accelerator: 'c', risk: 'destructive', feedback: 'inline', pages: ['activity'] },
  { id: 'activity.next-page', label: 'Older operations', accelerator: 'n', risk: 'immediate', feedback: 'inline', pages: ['activity'] },
  { id: 'activity.prev-page', label: 'Newer operations', accelerator: 'p', risk: 'immediate', feedback: 'inline', pages: ['activity'] },
  // System
  { id: 'system.mode', label: 'Switch mode', accelerator: 'm', risk: 'immediate', feedback: 'inline', pages: ['system'] },
  { id: 'system.save', label: 'Save settings', accelerator: 'Enter', risk: 'explicit-save', feedback: 'inline', pages: ['system'] },
  { id: 'system.restart', label: 'Restart core', accelerator: 'R', risk: 'destructive', feedback: 'details', pages: ['system'] },
  { id: 'system.stop', label: 'Stop core', accelerator: 'X', risk: 'destructive', feedback: 'details', pages: ['system'] },
  { id: 'system.update', label: 'Update core', accelerator: 'U', risk: 'destructive', feedback: 'details', pages: ['system'] },
  { id: 'system.rollback', label: 'Roll back core', accelerator: 'B', risk: 'destructive', feedback: 'details', pages: ['system'] },
];

export const ACTION_SPECS: readonly ActionSpec[] = [...PAGE_ACTIONS, ...GLOBAL_ACTIONS];

const BY_ID = new Map(ACTION_SPECS.map((spec) => [spec.id, spec]));

export function actionSpec(id: string): ActionSpec | undefined {
  return BY_ID.get(id);
}

/** Page actions first (the footer's priority), then the global actions. */
export function actionsForPage(page: PageId): readonly ActionSpec[] {
  return ACTION_SPECS.filter((spec) => spec.pages.includes(page));
}
