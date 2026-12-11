/**
 * Semantic design tokens (task 1.2).
 *
 * Pages never name a color. They name a role — brand, focus, active, danger —
 * and this module decides what that role looks like for the current terminal.
 * Three properties make the UI portable:
 *
 * 1. Defaults are basic ANSI names, so an 8/16-color SSH terminal renders the
 *    same hierarchy as a 256-color one. Nothing needs TrueColor.
 * 2. `NO_COLOR` and `TERM=dumb` drop every color and background; meaning then
 *    travels on bold text, `>` for focus and `●`/`*` for the current value.
 * 3. A legacy `theme.yaml` keeps working: its tabbar/section styles map onto
 *    tokens and any token it does not name falls back to the default. An
 *    optional `semantic:` block overrides individual tokens explicitly.
 */

import * as React from 'react';

import { colorEnabled } from '../ui.js';
import type { InkStyle, TuiTheme } from '../theme.js';

export const SEMANTIC_TOKENS = [
  'brand',
  'sectionTitle',
  'focus',
  'active',
  'text',
  'muted',
  'success',
  'warning',
  'danger',
  'upload',
  'download',
  'border',
  'disabled',
] as const;

export type TokenName = (typeof SEMANTIC_TOKENS)[number];

/** Unicode markers with an ASCII fallback that every terminal can print. */
export const TOKEN_MARKERS = {
  unicode: { focus: '>', active: '●', separator: '·', arrowUp: '↑', arrowDown: '↓' },
  ascii: { focus: '>', active: '*', separator: '-', arrowUp: '^', arrowDown: 'v' },
} as const;

export interface TokenMarkers {
  readonly focus: string;
  readonly active: string;
  readonly separator: string;
  readonly arrowUp: string;
  readonly arrowDown: string;
}

export interface TuiTokens {
  /** False when the terminal must not receive color at all. */
  readonly color: boolean;
  /** False when non-ASCII markers would not render. */
  readonly unicode: boolean;
  readonly styles: Readonly<Record<TokenName, InkStyle>>;
  readonly markers: TokenMarkers;
}

const DEFAULT_STYLES: Readonly<Record<TokenName, InkStyle>> = {
  brand: { fg: 'magenta', bold: true },
  sectionTitle: { fg: 'blue', bold: true },
  focus: { fg: 'cyan', bold: true },
  active: { fg: 'blue' },
  text: {},
  muted: { fg: 'gray' },
  success: { fg: 'green' },
  warning: { fg: 'yellow' },
  danger: { fg: 'red' },
  upload: { fg: 'greenBright' },
  download: { fg: 'cyanBright' },
  border: { fg: 'gray' },
  disabled: { fg: 'gray', dimColor: true },
};

/** Basic-ANSI defaults; no background, no TrueColor, no font assumptions. */
export function defaultTokenStyles(): Readonly<Record<TokenName, InkStyle>> {
  return DEFAULT_STYLES;
}

/**
 * A named palette. `default` is the palette the approved redraw baselines were
 * made with; `daily` is the Chinese dashboard palette defined by
 * `optimize-tui-daily-experience`.
 *
 * `daily` changes **one** role: the brand moves from magenta to cyan, so brand
 * and section titles share the blue-cyan family while focus stays cyan with its
 * `>` marker and the value in effect stays blue with `●`. Every other role is
 * the portable default, so a legacy `theme.yaml` and `NO_COLOR` behave exactly
 * as before.
 */
export type TokenPreset = 'default' | 'daily';

export const DAILY_STYLES: Readonly<Record<TokenName, InkStyle>> = {
  ...DEFAULT_STYLES,
  brand: { fg: 'cyan', bold: true },
};

export function presetStyles(preset: TokenPreset): Readonly<Record<TokenName, InkStyle>> {
  return preset === 'daily' ? DAILY_STYLES : DEFAULT_STYLES;
}

/**
 * Unicode markers need a UTF-8 locale. `TERM=dumb`, `LC_ALL=C` or an explicit
 * `CLASHTUI_ASCII=1` select the ASCII marker set instead.
 */
export function unicodeEnabled(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (env['CLASHTUI_ASCII'] === '1') return false;
  if (env['TERM'] === 'dumb') return false;
  const locale = env['LC_ALL'] ?? env['LC_CTYPE'] ?? env['LANG'] ?? '';
  if (locale === '') return true;
  return /utf-?8/i.test(locale);
}

/** Drop color/background; keep bold and dim so hierarchy survives. */
function withoutColor(style: InkStyle): InkStyle {
  const result: { bold?: boolean; dimColor?: boolean } = {};
  if (style.bold === true) result.bold = true;
  if (style.dimColor === true) result.dimColor = true;
  return result;
}

/**
 * Keep only what a theme may legitimately declare.
 *
 * `color`/`backgroundColor` are the Ink projection derived by `tokenStyle`; a
 * `theme.yaml` must never be able to inject them directly, so they are dropped
 * here and rebuilt from `fg`/`bg` at render time.
 */
function normalizeStyle(style: InkStyle): InkStyle {
  const result: { fg?: string; bg?: string; bold?: boolean; dimColor?: boolean } = {};
  if (style.fg !== undefined) result.fg = style.fg;
  if (style.bg !== undefined) result.bg = style.bg;
  if (style.bold === true) result.bold = true;
  if (style.dimColor === true) result.dimColor = true;
  return result;
}

export function defaultTokens(
  options: {
    readonly color?: boolean;
    readonly unicode?: boolean;
    readonly preset?: TokenPreset;
  } = {},
): TuiTokens {
  const unicode = options.unicode ?? true;
  return {
    color: options.color ?? true,
    unicode,
    styles: presetStyles(options.preset ?? 'default'),
    markers: unicode ? TOKEN_MARKERS.unicode : TOKEN_MARKERS.ascii,
  };
}

/**
 * Legacy `theme.yaml` → token mapping.
 *
 * - `tabbar.text` → `brand`, `tabbar.highlight` → `focus`
 * - the default section's `title`/`border`/`text`/`muted` → the same tokens
 * - `semantic.<token>` (if present) wins over both
 *
 * A token the file does not name keeps the new default, so an unmodified old
 * theme stays valid and new roles stay coherent.
 */
export function tokenOverridesFromTheme(theme: TuiTheme): Partial<Record<TokenName, InkStyle>> {
  const section = theme.sections['status'] ?? theme.sections['proxies'];
  const overrides: Partial<Record<TokenName, InkStyle>> = {
    brand: theme.tabbar.text,
    focus: theme.tabbar.highlight,
    sectionTitle: section?.title ?? {},
    border: section?.border ?? {},
    text: section?.text ?? {},
    muted: section?.muted ?? {},
  };
  for (const [name, style] of Object.entries(theme.semantic)) {
    if ((SEMANTIC_TOKENS as readonly string[]).includes(name)) {
      overrides[name as TokenName] = style;
    }
  }
  return overrides;
}

export function tokensFromTheme(
  theme: TuiTheme,
  options: {
    readonly color?: boolean;
    readonly unicode?: boolean;
    readonly preset?: TokenPreset;
  } = {},
): TuiTokens {
  const overrides = tokenOverridesFromTheme(theme);
  const styles = { ...presetStyles(options.preset ?? 'default') };
  for (const name of SEMANTIC_TOKENS) {
    const style = overrides[name];
    if (style !== undefined) styles[name] = normalizeStyle(style);
  }
  const unicode = options.unicode ?? true;
  return {
    color: options.color ?? true,
    unicode,
    styles,
    markers: unicode ? TOKEN_MARKERS.unicode : TOKEN_MARKERS.ascii,
  };
}

/**
 * The one entry point the shell uses: read env + TTY, optionally adapt a theme.
 * `theme` is `undefined` when no `theme.yaml` exists, which keeps the new
 * palette instead of the legacy built-in one.
 */
export function resolveTokens(options: {
  readonly theme?: TuiTheme | undefined;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly isTty?: boolean;
  readonly preset?: TokenPreset;
} = {}): TuiTokens {
  const env = options.env ?? process.env;
  const isTty = options.isTty ?? (process.stdout.isTTY === true);
  const color = colorEnabled(env, isTty);
  const unicode = unicodeEnabled(env);
  const preset = options.preset ?? 'default';
  const unicodeMarkers = { ...TOKEN_MARKERS.unicode } as TokenMarkers;
  const markers = unicode ? unicodeMarkers : (TOKEN_MARKERS.ascii as unknown as TokenMarkers);
  const base =
    options.theme === undefined
      ? defaultTokens({ color, unicode, preset })
      : tokensFromTheme(options.theme, { color, unicode, preset });
  if (!color) {
    const styles = { ...base.styles };
    for (const name of SEMANTIC_TOKENS) styles[name] = withoutColor(styles[name]);
    return { ...base, color: false, unicode, styles, markers };
  }
  return { ...base, color, unicode, markers };
}

/**
 * Ink props for one semantic role. Never throws on an unknown name.
 *
 * Ink's `<Text>` reads `color`/`backgroundColor`, not `fg`/`bg`; spreading the
 * bare token into `<Text>` therefore painted nothing. Mirror the semantic pair
 * into the Ink pair here (the single exit point every component uses) while
 * keeping `fg`/`bg` for the `borderColor` readers.
 */
export function tokenStyle(tokens: TuiTokens, name: TokenName): InkStyle {
  const style = tokens.styles[name] ?? {};
  if (style.fg === undefined && style.bg === undefined) return style;
  return {
    ...style,
    ...(style.fg === undefined ? {} : { color: style.fg }),
    ...(style.bg === undefined ? {} : { backgroundColor: style.bg }),
  };
}

/** Text marker for focus, always printable. */
export function focusMark(tokens: TuiTokens, focused: boolean): string {
  return focused ? tokens.markers.focus : ' ';
}

/** Marker for the value currently in effect, distinct from focus. */
export function activeMark(tokens: TuiTokens, active: boolean): string {
  return active ? tokens.markers.active : ' ';
}

const TokensContext = React.createContext<TuiTokens>(defaultTokens());

export function TokenProvider(props: {
  readonly tokens: TuiTokens;
  readonly children?: React.ReactNode;
}): React.ReactElement {
  return React.createElement(
    TokensContext.Provider,
    { value: props.tokens },
    props.children,
  );
}

/** Components read tokens from context; tests can render without a provider. */
export function useTokens(): TuiTokens {
  return React.useContext(TokensContext);
}

/**
 * Static guard used by the conventions test: no design module may name a raw
 * color. Only this module owns color literals.
 */
export const TOKEN_SOURCE_ALLOWLIST = ['tokens.ts'] as const;
