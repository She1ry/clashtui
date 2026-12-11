/**
 * Shared chrome for the four migrated pages (task 6.x).
 *
 * Every page uses the same `PageScreen` regions, the same status strip and the
 * same blocked-banner/feedback placement, so the seven pages read as one system
 * and the rail/top/selector/number-key routes stay identical.
 */

import * as React from 'react';

import type { FrameLayout } from '../../layout.js';
import type { TuiTokens } from '../tokens.js';
import { StatusStrip, type NavigationItem } from '../primitives.js';
import { InlineFeedback, type ActionItem } from '../controls.js';
import { PageScreen, type ScreenBanner } from './shared.js';

const h = React.createElement;

export interface ChromeProps {
  readonly layout: FrameLayout;
  readonly tokens: TuiTokens;
  readonly navigation: readonly NavigationItem[];
  readonly activePage: string;
  readonly focusedNavId: string | null;
  readonly selectorOpen?: boolean;
  readonly banner?: ScreenBanner | null;
  readonly status: readonly { readonly label: string; readonly value: string }[];
  readonly actions: readonly ActionItem[];
  readonly focusedActionId: string | null;
  readonly feedback?: {
    readonly tone: 'success' | 'warning' | 'danger' | 'muted';
    readonly text: string;
  } | null;
  readonly children?: React.ReactNode;
}

export function statusStrip(props: {
  readonly layout: FrameLayout;
  readonly items: readonly { readonly label: string; readonly value: string }[];
}): React.ReactElement {
  const width = props.layout.contentColumns;
  return props.layout.mode === 'wide'
    ? h(StatusStrip, { width, items: props.items })
    : h(StatusStrip, { width, prefix: 'ClashTui', items: props.items });
}

export function Chrome(props: ChromeProps): React.ReactElement {
  return h(
    PageScreen,
    {
      layout: props.layout,
      tokens: props.tokens,
      navigation: props.navigation,
      activePage: props.activePage,
      focusedNavId: props.focusedNavId,
      ...(props.selectorOpen === undefined ? {} : { selectorOpen: props.selectorOpen }),
      banner: props.banner ?? null,
      brand: statusStrip({ layout: props.layout, items: props.status }),
      actions: props.actions,
      focusedActionId: props.focusedActionId,
      feedback:
        props.feedback == null
          ? null
          : h(InlineFeedback, {
              tone: props.feedback.tone,
              text: props.feedback.text,
              width: props.layout.contentColumns,
            }),
    },
    props.children,
  );
}
