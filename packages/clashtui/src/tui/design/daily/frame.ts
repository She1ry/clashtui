/**
 * The daily dashboard shell (`optimize-tui-daily-experience`, task 1.1).
 *
 * One shell decides how the frame regions are filled, so the three preview
 * pages cannot drift apart. It reuses the layout budget from
 * `src/tui/layout.ts` — the same rows/regions the approved baselines use — and
 * differs in exactly three intended ways:
 *
 * 1. the brand is one line at 120×36 (the ASCII wordmark cost six);
 * 2. the action bar reserves a focusable `更多 N` control when the page has more
 *    actions than the row can show, instead of a non-focusable `+N more` hint;
 * 3. opening that control draws the remaining actions inside the content
 *    region, with their disabled reasons, and `Esc` returns to the trigger.
 *
 * It never submits anything: it renders descriptors and a focus id.
 */

import * as React from 'react';
import { Box, Text } from 'ink';

import { displayWidth, truncateDisplay } from '../../ui.js';
import type { FrameLayout } from '../../layout.js';
import { NavigationRail, TopNavigation, type NavigationItem } from '../primitives.js';
import { GlobalBanner, InlineFeedback, type ActionItem } from '../controls.js';
import { focusMark, tokenStyle, useTokens, type TokenName } from '../tokens.js';
import { DailyBrand, DailyNavigationSelector, PageHeader, Plain } from './primitives.js';
import { L } from './labels.js';

const h = React.createElement;

export interface DailyBanner {
  readonly tone: 'danger' | 'warning';
  readonly text: string;
  readonly actionHint?: string;
}

export interface DailyFeedback {
  readonly tone: 'success' | 'warning' | 'danger' | 'muted';
  readonly text: string;
}

/** Everything a daily page inherits from the shell. */
export interface DailyPageBase {
  readonly layout: FrameLayout;
  readonly navigation: readonly NavigationItem[];
  readonly activePage: string;
  readonly focusedNavId: string | null;
  readonly selectorOpen?: boolean;
  readonly banner?: DailyBanner | null;
  readonly actions: readonly ActionItem[];
  readonly focusedActionId: string | null;
  readonly more?: {
    readonly open: boolean;
    readonly focus: 'button' | 'menu' | null;
    readonly focusedId: string | null;
  } | null;
  readonly feedback?: DailyFeedback | null;
}

export interface DailyScreenProps {
  readonly layout: FrameLayout;
  readonly navigation: readonly NavigationItem[];
  readonly activePage: string;
  readonly focusedNavId: string | null;
  readonly selectorOpen?: boolean;
  readonly banner?: DailyBanner | null;
  readonly brandItems: readonly {
    readonly label: string;
    readonly value: string;
    readonly tone?: TokenName;
  }[];
  readonly title: string;
  readonly titleHint?: string;
  readonly titleHintTone?: TokenName;
  readonly actions: readonly ActionItem[];
  readonly focusedActionId: string | null;
  /** `null` when the page has nothing beyond the visible buttons. */
  readonly more?: {
    readonly open: boolean;
    readonly focus: 'button' | 'menu' | null;
    readonly focusedId: string | null;
  } | null;
  readonly feedback?: DailyFeedback | null;
  readonly children?: React.ReactNode;
}

function actionText(action: ActionItem): string {
  const accelerator = action.accelerator === null ? '' : ` ${action.accelerator}`;
  const reason =
    action.enabled || action.disabledReason === null ? '' : ` (${action.disabledReason})`;
  return `${action.enabled ? '[' : '('} ${action.label}${accelerator} ${action.enabled ? ']' : ')'}${reason}`;
}

/**
 * Split the action list into what fits on the row and what moves into `更多`.
 *
 * The overflow control keeps the count, so a reader knows an action is hidden
 * rather than missing. `null` means every action is already visible.
 */
export function fitDailyActions(
  actions: readonly ActionItem[],
  width: number,
): { readonly visible: readonly ActionItem[]; readonly hidden: number } {
  const separator = 3;
  const moreWidth = Math.min(16, Math.floor(width / 3));
  let used = 0;
  const visible: ActionItem[] = [];
  for (const action of actions) {
    // Each button costs its text, the marker cell and the space after it.
    const size = displayWidth(actionText(action)) + 2 + (visible.length === 0 ? 0 : separator);
    const reserve = actions.length > visible.length + 1 ? moreWidth : 0;
    if (visible.length > 0 && used + size + reserve > width) break;
    visible.push(action);
    used += size;
  }
  return { visible, hidden: Math.max(0, actions.length - visible.length) };
}

/** The focusable overflow menu, drawn inside the content region. */
export function MoreMenu(props: {
  readonly width: number;
  readonly height: number;
  readonly actions: readonly ActionItem[];
  readonly focusedId: string | null;
}): React.ReactElement {
  const tokens = useTokens();
  // Exact height: title + one row per action + hint, inside two borders. A box
  // one row short silently drops its title, so nothing here is estimated.
  const rows = Math.max(1, Math.min(props.actions.length, props.height - 4));
  const lines = props.actions.slice(0, rows);
  const hidden = props.actions.length - lines.length;
  const boxWidth = Math.min(props.width, 56);
  return h(
    Box,
    {
      flexDirection: 'column',
      borderStyle: 'round',
      borderColor: tokenStyle(tokens, 'focus').fg,
      width: boxWidth,
      height: lines.length + 4,
      flexShrink: 0,
      overflow: 'hidden',
    },
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, 'sectionTitle'), bold: true },
      truncateDisplay(`${L.more} · 其他操作`, boxWidth - 2),
    ),
    ...lines.map((action) =>
      h(
        Text,
        {
          key: action.id,
          wrap: 'truncate',
          ...tokenStyle(
            tokens,
            action.id === props.focusedId
              ? 'focus'
              : action.enabled
                ? 'text'
                : 'disabled',
          ),
        },
        truncateDisplay(
          `${focusMark(tokens, action.id === props.focusedId)} ${actionText(action)}`,
          Math.min(props.width, 56) - 2,
        ),
      ),
    ),
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
      truncateDisplay(
        hidden === 0 ? 'Enter 执行 · Esc 返回' : `Enter 执行 · Esc 返回 · 还有 ${String(hidden)} 项`,
        boxWidth - 2,
      ),
    ),
  );
}

export function DailyScreen(props: DailyScreenProps): React.ReactElement {
  const { layout } = props;
  const width = layout.contentColumns;
  const tokens = useTokens();
  const more = props.more ?? null;
  const fits = fitDailyActions(props.actions, width);
  const menuOpen = more !== null && more.open;
  const moreButtonWidth = 14;

  const navigation =
    layout.nav === 'rail'
      ? h(
          Box,
          { flexDirection: 'column', width: layout.railColumns, flexShrink: 0, overflow: 'hidden' },
          h(PageHeader, { width: layout.railColumns - 1, title: '导航' }),
          h(NavigationRail, {
            width: layout.railColumns - 1,
            items: props.navigation,
            active: props.activePage,
            focused: props.focusedNavId,
          }),
          h(Box, { flexGrow: 1 }),
          h(Plain, { text: 'Tab 切区域', tone: 'muted', width: layout.railColumns - 1 }),
          h(Plain, { text: 'C-k 搜索', tone: 'muted', width: layout.railColumns - 1 }),
        )
      : layout.nav === 'top'
        ? h(TopNavigation, {
            width,
            items: props.navigation,
            active: props.activePage,
            focused: props.focusedNavId,
          })
        : h(DailyNavigationSelector, {
            width,
            items: props.navigation,
            active: props.activePage,
            focused: props.focusedNavId === 'navigation',
            open: props.selectorOpen === true,
          });

  const buttons: React.ReactNode[] = [];
  fits.visible.forEach((action, index) => {
    const focused = action.id === props.focusedActionId;
    const tone: TokenName = !action.enabled ? 'disabled' : focused ? 'focus' : 'text';
    const separator = index === fits.visible.length - 1 ? '' : ` ${tokens.markers.separator} `;
    buttons.push(
      h(
        Text,
        { key: action.id, wrap: 'truncate', ...tokenStyle(tokens, tone) },
        `${focusMark(tokens, focused)} ${actionText(action)}${separator}`,
      ),
    );
  });
  if (fits.hidden > 0) {
    const moreFocused =
      more !== null && (more.focus === 'button' || more.focus === 'menu');
    buttons.push(
      h(
        Text,
        {
          key: '__more',
          wrap: 'truncate',
          ...tokenStyle(tokens, moreFocused ? 'focus' : 'text'),
        },
        ` ${tokens.markers.separator} ${focusMark(tokens, moreFocused)} [ ${L.more} ${String(
          fits.hidden,
        )} ${menuOpen ? '▲' : '▼'} ]`,
      ),
    );
  }

  const actionRow = h(
    Box,
    { flexDirection: 'row', height: 1, flexShrink: 0, overflow: 'hidden', width },
    ...(buttons.length === 0
      ? [h(Plain, { key: 'none', text: '无可执行操作', tone: 'muted' })]
      : buttons),
  );

  const bodyRows = Math.max(1, layout.regions.content - 1);
  // The menu lists what the row could not show, so opening it never repeats a
  // button that is already visible next to it.
  const body = menuOpen
    ? h(MoreMenu, {
        width,
        height: bodyRows,
        actions: props.actions.slice(fits.visible.length),
        focusedId: more.focusedId,
      })
    : props.children;

  const contentColumn = h(
    Box,
    {
      flexDirection: 'column',
      height: bodyRows,
      width,
      flexShrink: 0,
      overflow: 'hidden',
    },
    body,
  );

  const middle =
    layout.nav === 'rail'
      ? h(
          Box,
          {
            flexDirection: 'row',
            height: layout.regions.content,
            flexShrink: 0,
            width: layout.columns - layout.paddingX * 2,
          },
          navigation,
          h(
            Box,
            {
              key: 'content',
              flexDirection: 'column',
              width,
              height: layout.regions.content,
              flexShrink: 0,
              overflow: 'hidden',
            },
            h(PageHeader, {
              width,
              title: props.title,
              ...(props.titleHint === undefined ? {} : { hint: props.titleHint }),
              ...(props.titleHintTone === undefined ? {} : { hintTone: props.titleHintTone }),
            }),
            contentColumn,
          ),
        )
      : h(
          Box,
          { flexDirection: 'column', width, height: layout.regions.content, flexShrink: 0, overflow: 'hidden' },
          h(PageHeader, {
            width,
            title: props.title,
            ...(props.titleHint === undefined ? {} : { hint: props.titleHint }),
            ...(props.titleHintTone === undefined ? {} : { hintTone: props.titleHintTone }),
          }),
          contentColumn,
        );

  const region = (key: string, rows: number, child: React.ReactNode): React.ReactElement | null =>
    rows <= 0
      ? null
      : h(
          Box,
          {
            key,
            flexDirection: 'column',
            height: rows,
            width: layout.columns - layout.paddingX * 2,
            flexShrink: 0,
            overflow: 'hidden',
          },
          child,
        );

  if (layout.safety) {
    return h(
      Box,
      {
        flexDirection: 'column',
        width: layout.columns,
        height: layout.rows,
        overflow: 'hidden',
        flexShrink: 0,
      },
      h(Plain, {
        width: layout.columns,
        tone: 'warning',
        text: `终端过小 (${String(layout.columns)}×${String(layout.rows)})`,
      }),
      h(Plain, { width: layout.columns, tone: 'text', text: '请调整到 60×18 或更大' }),
      h(Plain, { width: layout.columns, tone: 'muted', text: '未提交任何操作 · q 退出' }),
    );
  }

  return h(
    Box,
    {
      flexDirection: 'column',
      width: layout.columns,
      height: layout.rows,
      paddingX: layout.paddingX,
      overflow: 'hidden',
      flexShrink: 0,
    },
    region(
      'banner',
      layout.regions.banner,
      props.banner === undefined || props.banner === null
        ? null
        : h(GlobalBanner, {
            tone: props.banner.tone,
            text: props.banner.text,
            width,
            ...(props.banner.actionHint === undefined
              ? {}
              : { actionHint: props.banner.actionHint }),
          }),
    ),
    region(
      'brand',
      layout.regions.brand,
      h(DailyBrand, { width, items: props.brandItems }),
    ),
    region('nav', layout.regions.navigation, navigation),
    middle,
    region('actions', layout.regions.actions, actionRow),
    region(
      'feedback',
      layout.regions.feedback,
      props.feedback === undefined || props.feedback === null
        ? null
        : h(InlineFeedback, {
            tone: props.feedback.tone,
            text: props.feedback.text,
            width,
          }),
    ),
  );
}

