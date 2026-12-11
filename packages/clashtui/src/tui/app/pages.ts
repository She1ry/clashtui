/**
 * The fixed page table (tasks 4.8/5.1).
 *
 * One list drives the number keys, the wide rail, the compact top navigation
 * and the 60×18 selector; there is no second routing table.
 */

import type { ShellView } from '../shell.js';
import type { NavigationItem } from '../design/primitives.js';

export interface PageSpec {
  readonly id: ShellView;
  readonly label: string;
  readonly index: number;
}

export const PAGE_TABLE: readonly PageSpec[] = [
  { id: 'overview', label: 'Overview', index: 1 },
  { id: 'proxies', label: 'Proxies', index: 2 },
  { id: 'profiles', label: 'Profiles', index: 3 },
  { id: 'connections', label: 'Connections', index: 4 },
  { id: 'logs', label: 'Logs', index: 5 },
  { id: 'activity', label: 'Activity', index: 6 },
  { id: 'system', label: 'System', index: 7 },
];

export type PageId = PageSpec['id'];

export const PAGE_BY_NUMBER: Readonly<Record<string, ShellView>> = Object.fromEntries(
  PAGE_TABLE.map((page) => [String(page.index), page.id]),
);

export function navigationItems(): readonly NavigationItem[] {
  return PAGE_TABLE.map((page) => ({ id: page.id, label: page.label, index: page.index }));
}

export function pageLabel(id: string): string {
  return PAGE_TABLE.find((page) => page.id === id)?.label ?? id;
}
