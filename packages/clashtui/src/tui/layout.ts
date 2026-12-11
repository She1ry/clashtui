/**
 * Pure frame layout (task 1.3).
 *
 * The shell owns the screen. Every row is assigned to exactly one semantic
 * region before a page renders, and a page only receives `contentRows` /
 * `contentColumns`. No component may append a sibling row and push the action
 * bar off screen; the frame clips to the budget instead.
 *
 * Regions, top to bottom:
 *
 * | banner       | cross-page blocking state (0 or 1 row)                  |
 * | brand/status | product identity and live strip (0 or 1 row)            |
 * | navigation   | top navigation / page selector (0 in the wide rail)     |
 * | content      | the page body (the only region that may scroll)         |
 * | actions      | context action bar (always 1 row when usable)           |
 * | feedback     | inline result of the focused action (0 or 1 row)        |
 *
 * Below 60×18 the frame degrades to a single safety row: the current route and
 * a quit hint. Layout is pure data — it never starts an action or drops a
 * draft.
 */

export const MINIMUM_SIZE = { columns: 60, rows: 18 } as const;

/** The three documented baselines; anything smaller maps to the lower tier. */
export const LAYOUT_BASELINES = {
  wide: { columns: 120, rows: 36 },
  compact: { columns: 80, rows: 24 },
  narrow: { columns: 60, rows: 18 },
} as const;

export type LayoutMode = 'wide' | 'compact' | 'narrow' | 'too-small';
export type NavigationKind = 'rail' | 'top' | 'selector';
export type BrandKind = 'wordmark' | 'title' | 'hidden';

export interface FrameRegions {
  readonly banner: number;
  readonly brand: number;
  readonly navigation: number;
  readonly content: number;
  readonly actions: number;
  readonly feedback: number;
}

export interface FrameLayout {
  readonly mode: LayoutMode;
  readonly columns: number;
  readonly rows: number;
  readonly regions: FrameRegions;
  /** Columns a page may paint, after rail and outer padding. */
  readonly contentColumns: number;
  readonly railColumns: number;
  readonly paddingX: number;
  readonly nav: NavigationKind;
  readonly brand: BrandKind;
  /** True below the supported minimum; pages render only the safety notice. */
  readonly safety: boolean;
  readonly tooSmall: boolean;
  /** Total rows claimed by the regions; equals `rows` unless safety mode. */
  readonly totalRows: number;
}

export interface FrameLayoutOptions {
  /** A cross-page blocking banner is present. */
  readonly banner?: boolean;
  /** The focused action has a local result to show. */
  readonly feedback?: boolean;
}

export const RAIL_COLUMNS = 20;

export function layoutMode(columns: number, rows: number): LayoutMode {
  if (columns < MINIMUM_SIZE.columns || rows < MINIMUM_SIZE.rows) return 'too-small';
  if (columns >= LAYOUT_BASELINES.wide.columns && rows >= LAYOUT_BASELINES.wide.rows) {
    return 'wide';
  }
  if (columns >= LAYOUT_BASELINES.compact.columns && rows >= LAYOUT_BASELINES.compact.rows) {
    return 'compact';
  }
  return 'narrow';
}

function int(value: number, fallback = 0): number {
  return Number.isFinite(value) ? Math.floor(value) : fallback;
}

export function frameLayout(
  columns: number,
  rows: number,
  options: FrameLayoutOptions = {},
): FrameLayout {
  const safeColumns = Math.max(1, int(columns, 1));
  const safeRows = Math.max(1, int(rows, 1));
  const mode = layoutMode(safeColumns, safeRows);
  const banner = options.banner === true ? 1 : 0;
  const feedback = options.feedback === true ? 1 : 0;

  if (mode === 'too-small') {
    const content = Math.min(safeRows, 3);
    return {
      mode,
      columns: safeColumns,
      rows: safeRows,
      regions: { banner: 0, brand: 0, navigation: 0, content, actions: 0, feedback: 0 },
      contentColumns: safeColumns,
      railColumns: 0,
      paddingX: 0,
      nav: 'selector',
      brand: 'hidden',
      safety: true,
      tooSmall: true,
      totalRows: content,
    };
  }

  const wide = mode === 'wide';
  const narrow = mode === 'narrow';
  const paddingX = narrow ? 0 : 1;
  const railColumns = wide ? Math.min(RAIL_COLUMNS, Math.max(0, safeColumns - 40)) : 0;
  const brand = wide ? 1 : narrow ? 0 : 1;
  const navigation = wide ? 0 : 1;
  const actions = 1;
  const chrome = banner + brand + navigation + actions + feedback;
  const content = safeRows - chrome;

  return {
    mode,
    columns: safeColumns,
    rows: safeRows,
    regions: { banner, brand, navigation, content, actions, feedback },
    contentColumns: Math.max(1, safeColumns - paddingX * 2 - railColumns),
    railColumns,
    paddingX,
    nav: wide ? 'rail' : narrow ? 'selector' : 'top',
    brand: wide ? 'wordmark' : narrow ? 'hidden' : 'title',
    safety: false,
    tooSmall: false,
    totalRows: chrome + content,
  };
}

/**
 * Structural guarantees a frame must satisfy. Returns human-readable problems
 * so both the unit test and a component test can name the violated rule.
 */
export function validateLayout(layout: FrameLayout): readonly string[] {
  const problems: string[] = [];
  const { regions } = layout;
  for (const [name, value] of Object.entries(regions)) {
    if (!Number.isInteger(value) || value < 0) {
      problems.push(`${name} rows must be a non-negative integer (got ${String(value)})`);
    }
  }
  const sum = Object.values(regions).reduce((total, value) => total + value, 0);
  if (sum > layout.rows) {
    problems.push(`regions claim ${String(sum)} rows but the terminal has ${String(layout.rows)}`);
  }
  if (!layout.safety && sum !== layout.rows) {
    problems.push(
      `regions claim ${String(sum)} rows, expected exactly ${String(layout.rows)}`,
    );
  }
  if (regions.content < 1) problems.push('content region must have at least one row');
  if (layout.contentColumns < 1) problems.push('content columns must be positive');
  if (layout.columns < 1 || layout.rows < 1) problems.push('frame is empty');
  if (layout.mode === 'wide' && (layout.columns < 120 || layout.rows < 36)) {
    problems.push('wide mode requires at least 120x36');
  }
  if (layout.mode === 'narrow' && (layout.columns < 60 || layout.rows < 18)) {
    problems.push('narrow mode requires at least 60x18');
  }
  if (!layout.safety && regions.actions < 1) {
    problems.push('a usable frame always keeps an action row');
  }
  if (layout.safety && (regions.banner > 0 || regions.brand > 0 || regions.actions > 0)) {
    problems.push('the safety frame must not reserve page chrome');
  }
  return problems;
}

/** Card columns for a content band: 3/2/1 by mode, never wider than asked. */
export function cardColumns(mode: LayoutMode, requested: number): number {
  if (mode === 'wide') return Math.max(1, Math.min(3, int(requested, 2)));
  if (mode === 'compact') return Math.min(2, Math.max(1, int(requested, 1)));
  return 1;
}

/**
 * Side-by-side list/detail columns for the wide layout only. Narrow and compact
 * use a list↔detail round trip instead, so they get `null` and cannot pretend
 * to have two panes.
 */
export function splitColumns(
  layout: FrameLayout,
): { readonly list: number; readonly detail: number } | null {
  if (layout.mode !== 'wide') return null;
  const available = layout.contentColumns;
  if (available < 60) return null;
  const list = Math.max(24, Math.floor(available * 0.4));
  return { list, detail: Math.max(20, available - list - 1) };
}

/** Rows a bounded list may paint inside the content region. */
export function viewportRows(
  layout: FrameLayout,
  reserved: { readonly title?: number; readonly actions?: number; readonly feedback?: number } = {},
): number {
  const used = (reserved.title ?? 0) + (reserved.actions ?? 0) + (reserved.feedback ?? 0);
  return Math.max(1, layout.regions.content - used);
}
