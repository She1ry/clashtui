/**
 * `theme.yaml` loading and the built-in palette (`tui/theme.rs`).
 *
 * The TUI only needs foreground/background/bold; parsing accepts the same
 * section names and the `mihomo` override.
 */

import { existsSync, readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import type { CoreType } from '../config/profile.js';

export interface InkStyle {
  /** Semantic foreground, as parsed from `theme.yaml` or a design token. */
  readonly fg?: string;
  /** Semantic background, as parsed from `theme.yaml` or a design token. */
  readonly bg?: string;
  /**
   * Ink `<Text>` foreground projection of `fg`. `tokenStyle` derives it; it is
   * never parsed from a theme, because Ink silently ignores a `fg` prop.
   */
  readonly color?: string;
  /** Ink `<Text>` background projection of `bg`; never parsed from a theme. */
  readonly backgroundColor?: string;
  readonly bold?: boolean;
  /** Ink's dim attribute; used by the `disabled` token without color. */
  readonly dimColor?: boolean;
}

export interface SectionTheme {
  readonly border: InkStyle;
  readonly highlight: InkStyle;
  readonly text: InkStyle;
  readonly muted: InkStyle;
  readonly title: InkStyle;
  readonly extra: Readonly<Record<string, InkStyle>>;
}

export interface TuiTheme {
  readonly tabbar: { readonly text: InkStyle; readonly highlight: InkStyle };
  readonly popup: { readonly border: InkStyle; readonly text: InkStyle };
  readonly sections: Readonly<Record<string, SectionTheme>>;
  /**
   * Optional `semantic:` overrides keyed by design-token name. Kept as a plain
   * map so the theme parser does not depend on the token module; the token
   * adapter validates the names.
   */
  readonly semantic: Readonly<Record<string, InkStyle>>;
}

type JsonMap = Record<string, unknown>;

const AI = 'mihomo';
const SECTION_NAMES = [
  'connections',
  'proxies',
  'settings',
  'srvctl',
  'logs',
  'status',
  'file',
] as const;

const LEGACY_KEYS = ['tab', 'bars', 'connection_tab', 'profile_tab', 'browser'];

function isMap(value: unknown): value is JsonMap {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function style(value: unknown): InkStyle {
  if (!isMap(value)) return {};
  const result: { fg?: string; bg?: string; bold?: boolean; dimColor?: boolean } = {};
  const fg = value['fg'];
  if (typeof fg === 'string') result.fg = fg;
  else if (typeof fg === 'number') result.fg = String(fg);
  const bg = value['bg'];
  if (typeof bg === 'string') result.bg = bg;
  else if (typeof bg === 'number') result.bg = String(bg);
  if (value['bold'] === true) result.bold = true;
  if (value['dim'] === true || value['dimColor'] === true) result.dimColor = true;
  return result;
}

const DEFAULT_SECTION: SectionTheme = {
  border: { fg: '#00cc99' },
  highlight: { bg: '#404040', bold: true },
  text: {},
  muted: { fg: '#808080' },
  title: { fg: '#00cc99', bold: true },
  extra: {
    node_link: { fg: '#64b496' },
    node_file: { fg: '#dcdcdc' },
    node_tcp: { fg: 'cyan' },
    node_udp: { fg: 'yellow' },
  },
};

function defaultTheme(): TuiTheme {
  return {
    tabbar: { text: { fg: '#009999' }, highlight: { fg: '#2ecc71' } },
    popup: { border: { fg: '#006666' }, text: { fg: '#2ecc71' } },
    sections: Object.fromEntries(
      SECTION_NAMES.map((name) => [name, DEFAULT_SECTION]),
    ),
    semantic: {},
  };
}

function sectionFrom(value: unknown, fallback: SectionTheme): SectionTheme {
  if (!isMap(value)) return fallback;
  const extra = { ...fallback.extra };
  for (const [key, raw] of Object.entries(value)) {
    if (['border', 'highlight', 'text', 'muted', 'title'].includes(key)) continue;
    if (isMap(raw)) extra[key] = style(raw);
  }
  return {
    border: isMap(value['border']) ? style(value['border']) : fallback.border,
    highlight: isMap(value['highlight'])
      ? style(value['highlight'])
      : fallback.highlight,
    text: isMap(value['text']) ? style(value['text']) : fallback.text,
    muted: isMap(value['muted']) ? style(value['muted']) : fallback.muted,
    title: isMap(value['title']) ? style(value['title']) : fallback.title,
    extra,
  };
}

/** Parse a theme mapping (already core-merged). */
export function parseTheme(value: unknown): TuiTheme {
  if (!isMap(value)) return defaultTheme();
  const defaults = defaultTheme();
  const palette = isMap(value['default']) ? value['default'] : {};
  const base = sectionFrom(palette, DEFAULT_SECTION);

  const sections: Record<string, SectionTheme> = {};
  for (const name of SECTION_NAMES) {
    sections[name] = sectionFrom(value[name], base);
  }
  // `file` always uses defaults in the Rust theme loader.
  sections['file'] = DEFAULT_SECTION;

  return {
    tabbar: {
      text: isMap(value['tabbar'])
        ? style((value['tabbar'] as JsonMap)['text'])
        : defaults.tabbar.text,
      highlight: isMap(value['tabbar'])
        ? style((value['tabbar'] as JsonMap)['highlight'])
        : defaults.tabbar.highlight,
    },
    popup: {
      border: isMap(value['popup'])
        ? style((value['popup'] as JsonMap)['border'])
        : defaults.popup.border,
      text: isMap(value['popup'])
        ? style((value['popup'] as JsonMap)['text'])
        : defaults.popup.text,
    },
    sections,
    semantic: semanticOverrides(value['semantic']),
  };
}

/** `semantic: { brand: { fg: blue, bold: true } }`; unknown names are kept
 * as-is and ignored by the token adapter. */
function semanticOverrides(value: unknown): Readonly<Record<string, InkStyle>> {
  if (!isMap(value)) return {};
  const result: Record<string, InkStyle> = {};
  for (const [name, raw] of Object.entries(value)) {
    if (isMap(raw)) result[name] = style(raw);
  }
  return result;
}

/**
 * Load `<config-root>/theme.yaml`. Missing files and old/invalid formats fall
 * back to the built-in theme instead of failing the TUI.
 */
export function loadTheme(path: string, core: CoreType): TuiTheme {
  if (!existsSync(path)) return defaultTheme();
  let value: unknown;
  try {
    value = parseYaml(readFileSync(path, 'utf8'));
  } catch {
    return defaultTheme();
  }
  if (!isMap(value)) return defaultTheme();
  if (LEGACY_KEYS.some((key) => key in value)) return defaultTheme();

  const merged: JsonMap = { ...value };
  const coreSection = merged[AI];
  if (isMap(coreSection)) {
    Object.assign(merged, coreSection);
  }
  delete merged[AI];
  return parseTheme(merged);
}

export function defaultSectionTheme(): SectionTheme {
  return DEFAULT_SECTION;
}

/**
 * Load a theme only when the file exists. The token adapter uses this so a
 * missing `theme.yaml` keeps the new default palette instead of adopting the
 * legacy built-in colors.
 */
export function loadOptionalTheme(
  path: string,
  core: CoreType,
): TuiTheme | undefined {
  if (!existsSync(path)) return undefined;
  return loadTheme(path, core);
}

export function builtInTheme(): TuiTheme {
  return defaultTheme();
}
