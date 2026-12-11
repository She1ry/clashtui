/**
 * Adaptive seven-view shell (task 10.3).
 *
 * Layout is derived only from terminal dimensions. Changing size never calls a
 * business action and never clears a draft; drafts are keyed by view.
 */

import * as React from 'react';
import { Box, Text } from 'ink';

import { focusMarker, semanticStyle, truncateDisplay } from './ui.js';
import { SHELL_FOOTER_ROWS } from './v2/view-state.js';

export const SHELL_VIEWS = [
  'overview',
  'proxies',
  'profiles',
  'connections',
  'logs',
  'activity',
  'system',
] as const;
export type ShellView = (typeof SHELL_VIEWS)[number];

export type ShellLayout = 'wide' | 'compact' | 'single';

export interface ShellLayoutSpec {
  readonly mode: ShellLayout;
  readonly nav: 'sidebar' | 'top' | 'compact';
  readonly columns: number;
  readonly rows: number;
  /** Rows the page body may paint; the shell owns the rest of the screen. */
  readonly contentRows: number;
  /** Rows reserved for the footer slot (notice, action bar, hint). */
  readonly footerRows: number;
}

/**
 * Layout is a row budget, not a hint: header + navigation + status + footer are
 * subtracted from the terminal height so the shell never exceeds the screen.
 */
export function layoutFor(
  columns: number,
  rows: number,
  footerRows: number = SHELL_FOOTER_ROWS,
): ShellLayoutSpec {
  const safeColumns = Math.max(1, Math.floor(columns));
  const safeRows = Math.max(1, Math.floor(rows));
  const footer = Math.max(0, Math.min(safeRows, Math.floor(footerRows)));
  const mode: ShellLayout = safeColumns >= 100 && safeRows >= 30
    ? 'wide'
    : safeColumns >= 70 && safeRows >= 20
      ? 'compact'
      : 'single';
  const nav = mode === 'wide' ? 'sidebar' : mode === 'compact' ? 'top' : 'compact';
  // Sidebar navigation shares the body row; top/compact navigation owns one.
  const chrome = (nav === 'sidebar' ? 1 : 2) + 1;
  return {
    mode,
    nav,
    columns: safeColumns,
    rows: safeRows,
    footerRows: footer,
    contentRows: Math.max(1, safeRows - chrome - footer),
  };
}

export class ShellState {
  readonly layout: ShellLayoutSpec;
  readonly view: ShellView;
  private readonly drafts: Map<ShellView, string>;
  private readonly history: ShellView[];

  constructor(options: {
    readonly columns: number;
    readonly rows: number;
    readonly view?: ShellView;
    readonly drafts?: ReadonlyMap<ShellView, string>;
    readonly footerRows?: number;
  }) {
    this.layout = layoutFor(options.columns, options.rows, options.footerRows);
    this.view = options.view ?? 'overview';
    this.drafts = new Map(options.drafts ?? []);
    this.history = [this.view];
  }

  private withView(view: ShellView, history: readonly ShellView[]): ShellState {
    const next = new ShellState({
      columns: this.layout.columns,
      rows: this.layout.rows,
      view,
      drafts: this.drafts,
      footerRows: this.layout.footerRows,
    });
    next.history.push(...history);
    return next;
  }

  resize(columns: number, rows: number): ShellState {
    return new ShellState({
      columns,
      rows,
      view: this.view,
      drafts: this.drafts,
      footerRows: this.layout.footerRows,
    });
  }

  navigate(view: ShellView): ShellState {
    return this.withView(view, [...this.history, view]);
  }

  back(): ShellState {
    if (this.history.length <= 1) return this;
    const history = this.history.slice(0, -1);
    return this.withView(history[history.length - 1] as ShellView, history);
  }

  draft(view: ShellView = this.view): string {
    return this.drafts.get(view) ?? '';
  }

  setDraft(value: string, view: ShellView = this.view): ShellState {
    const next = this.withView(this.view, this.history);
    next.drafts.set(view, value);
    return next;
  }
}

export interface AdaptiveShellProps {
  readonly state: ShellState;
  readonly title: string;
  readonly status?: string;
  /** Fixed-height slot below the body; children are clipped to its rows. */
  readonly footer?: React.ReactNode;
  readonly children?: React.ReactNode;
}

const SIDEBAR_COLUMNS = 22;

function navItems(state: ShellState, width: number): React.ReactElement {
  const sidebar = state.layout.nav === 'sidebar';
  if (sidebar) {
    return React.createElement(
      Box,
      { flexDirection: 'column', width: SIDEBAR_COLUMNS, flexShrink: 0 },
      ...SHELL_VIEWS.map((view) =>
        React.createElement(
          Text,
          {
            key: view,
            ...semanticStyle(view === state.view ? 'accent' : 'muted'),
            bold: view === state.view,
          },
          truncateDisplay(`${focusMarker(view === state.view)} ${view}`, SIDEBAR_COLUMNS),
        ),
      ),
    );
  }
  // A wrapping navigation row would silently eat body rows; truncate it.
  return React.createElement(
    Text,
    semanticStyle('muted'),
    truncateDisplay(
      SHELL_VIEWS.map((view) => `${view === state.view ? '>' : ' '} ${view}`).join(' · '),
      width,
    ),
  );
}

export function AdaptiveShell(props: AdaptiveShellProps): React.ReactElement {
  const { state } = props;
  const { layout } = state;
  const paddingX = layout.mode === 'single' ? 0 : 1;
  const outerWidth = Math.max(1, layout.columns - paddingX * 2);
  const sidebar = layout.nav === 'sidebar';
  const contentWidth = Math.max(
    1,
    outerWidth - (sidebar ? SIDEBAR_COLUMNS : 0),
  );
  const title = `${props.title} · ${state.view}${state.draft() === '' ? '' : ' · draft'}`;
  const header = React.createElement(
    Text,
    { bold: true },
    truncateDisplay(title, contentWidth),
  );
  // overflow=hidden makes the row budget authoritative: a page that paints more
  // than contentRows is clipped instead of scrolling the whole screen.
  // The header shares the body area in sidebar mode, so that area is one row
  // taller than the page budget; overflow=hidden keeps the budget authoritative.
  const content = React.createElement(
    Box,
    {
      flexDirection: 'column',
      height: layout.contentRows + 1,
      overflow: 'hidden',
      flexShrink: 0,
    },
    header,
    props.children,
  );
  const status = props.status === undefined
    ? null
    : React.createElement(
        Text,
        semanticStyle('muted'),
        truncateDisplay(props.status, outerWidth),
      );
  const footer = props.footer === undefined
    ? null
    : React.createElement(
        Box,
        {
          flexDirection: 'column',
          height: layout.footerRows,
          overflow: 'hidden',
          flexShrink: 0,
          width: outerWidth,
        },
        props.footer,
      );
  const body = sidebar
    ? React.createElement(
        Box,
        { flexDirection: 'row', height: layout.contentRows + 1, flexShrink: 0 },
        navItems(state, SIDEBAR_COLUMNS),
        React.createElement(Box, { flexDirection: 'column', width: contentWidth }, content),
      )
    : React.createElement(
        Box,
        {
          flexDirection: 'column',
          height: layout.contentRows,
          overflow: 'hidden',
          flexShrink: 0,
        },
        props.children,
      );
  const children = sidebar ? [body] : [header, navItems(state, outerWidth), body];
  return React.createElement(
    Box,
    {
      flexDirection: 'column',
      width: layout.columns,
      height: layout.rows,
      paddingX,
      overflow: 'hidden',
      flexShrink: 0,
    },
    ...children,
    status,
    footer,
  );
}
