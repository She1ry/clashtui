/**
 * One focus controller, one key owner (task 1.7).
 *
 * Input routing used to be a chain of `useInput` branches spread across the
 * shell and every overlay, which made "who handles this key?" unanswerable.
 * Here a key press becomes exactly one `FocusCommand`; the shell only executes
 * the command. The rules are:
 *
 * | key                     | owner                                        |
 * |-------------------------|----------------------------------------------|
 * | Esc                     | top scope (modal → close, page → cancel)      |
 * | Tab / Shift+Tab         | region cycle inside the current scope          |
 * | arrows, j/k             | focused region's list/grid                    |
 * | Enter                   | the focused control                           |
 * | printable inside a field| that field                                    |
 * | printable in a modal    | that modal (never the page behind it)          |
 * | 1–7, ?, q, Ctrl+K       | global accelerators                           |
 * | any registered key      | the action registered for the current scope   |
 *
 * Object focus is kept by stable id, so sorting, filtering and refresh keep the
 * same object focused. A modal traps input: nothing reaches the page behind it.
 */

export type FocusRegion = 'navigation' | 'content' | 'actions';

export const DEFAULT_REGIONS: readonly FocusRegion[] = ['navigation', 'content', 'actions'];

export interface KeyEvent {
  readonly input: string;
  readonly key: {
    readonly escape?: boolean;
    readonly return?: boolean;
    readonly tab?: boolean;
    readonly shift?: boolean;
    readonly ctrl?: boolean;
    readonly backspace?: boolean;
    readonly delete?: boolean;
    readonly upArrow?: boolean;
    readonly downArrow?: boolean;
    readonly leftArrow?: boolean;
    readonly rightArrow?: boolean;
    readonly meta?: boolean;
  };
}

export type FocusCommand =
  | { readonly kind: 'navigate'; readonly index: number }
  | { readonly kind: 'help' }
  | { readonly kind: 'search' }
  | { readonly kind: 'quit' }
  | { readonly kind: 'cycle'; readonly delta: 1 | -1 }
  | { readonly kind: 'move'; readonly delta: 1 | -1 }
  | { readonly kind: 'activate'; readonly targetId: string; readonly modal: boolean }
  | { readonly kind: 'close'; readonly scope: string; readonly restoredTarget: string | null }
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'backspace' }
  | { readonly kind: 'accelerator'; readonly key: string; readonly modal: boolean };

export interface ScopeState {
  readonly id: string;
  readonly kind: 'app' | 'modal';
  readonly textInput: boolean;
  readonly region: FocusRegion;
  readonly targets: Readonly<Record<FocusRegion, string | null>>;
}

export interface DecideOptions {
  /** Keys registered by the current scope's action registry. */
  readonly accelerators?: readonly string[];
  /** Highest page index for the 1–7 table (inclusive). */
  readonly lastPage?: number;
}

const PRINTABLE = /^[\x20-\x7e]$/;

function isPrintable(input: string): boolean {
  return PRINTABLE.test(input);
}

export class FocusController {
  readonly regions: readonly FocusRegion[];
  private stack: ScopeState[];

  constructor(options: { readonly regions?: readonly FocusRegion[]; readonly root?: string } = {}) {
    this.regions = options.regions ?? DEFAULT_REGIONS;
    this.stack = [
      {
        id: options.root ?? 'app',
        kind: 'app',
        textInput: false,
        region: this.regions[0] as FocusRegion,
        targets: this.emptyTargets(),
      },
    ];
  }

  private emptyTargets(): Record<FocusRegion, string | null> {
    return Object.fromEntries(this.regions.map((region) => [region, null])) as Record<
      FocusRegion,
      string | null
    >;
  }

  private get top(): ScopeState {
    return this.stack[this.stack.length - 1] as ScopeState;
  }

  private replaceTop(next: Partial<ScopeState>): void {
    this.stack[this.stack.length - 1] = { ...this.top, ...next };
  }

  get depth(): number {
    return this.stack.length;
  }

  get modal(): { readonly kind: string; readonly textInput: boolean } | null {
    const top = this.top;
    if (top.kind !== 'modal') return null;
    return { kind: top.id, textInput: top.textInput };
  }

  get scope(): ScopeState {
    return this.top;
  }

  get region(): FocusRegion {
    return this.top.region;
  }

  get target(): string | null {
    return this.top.targets[this.top.region];
  }

  targetOf(region: FocusRegion): string | null {
    return this.top.targets[region];
  }

  /** Open a modal scope; it starts focused on its own first target. */
  openModal(
    kind: string,
    options: {
      readonly targetId: string;
      readonly textInput?: boolean;
      readonly region?: FocusRegion;
    } = { targetId: 'modal' },
  ): void {
    const region = options.region ?? 'content';
    const targets = this.emptyTargets();
    targets[region] = options.targetId;
    this.stack.push({
      id: kind,
      kind: 'modal',
      textInput: options.textInput ?? false,
      region,
      targets,
    });
  }

  /** Close the top modal, restoring the target that opened it. */
  closeModal(): { readonly kind: string; readonly restoredTarget: string | null } | null {
    if (this.top.kind !== 'modal' || this.stack.length === 1) return null;
    const closing = this.stack.pop() as ScopeState;
    return {
      kind: closing.id,
      restoredTarget: this.top.targets[this.top.region],
    };
  }

  setTextInput(value: boolean): void {
    this.replaceTop({ textInput: value });
  }

  focus(region: FocusRegion, targetId: string | null): void {
    const targets = { ...this.top.targets, [region]: targetId };
    this.replaceTop({ region, targets });
  }

  cycle(delta: 1 | -1): FocusRegion {
    const index = this.regions.indexOf(this.top.region);
    const next = (index + (delta === 1 ? 1 : -1) + this.regions.length) % this.regions.length;
    this.replaceTop({ region: this.regions[next] as FocusRegion });
    return this.top.region;
  }

  /**
   * Re-resolve a stored focus target against a freshly loaded list. Returns
   * `null` when the object disappeared, which lets the caller clamp instead of
   * silently focusing a different row.
   */
  resolveTarget(targetIds: readonly string[]): string | null {
    const current = this.target;
    if (current === null) return null;
    return targetIds.includes(current) ? current : null;
  }

  /**
   * Decide who owns this key. Returning `null` means "nobody": the key is not
   * bound in the current scope, and the terminal receives nothing from us.
   */
  decide(event: KeyEvent, options: DecideOptions = {}): FocusCommand | null {
    const { key } = event;
    const modal = this.top.kind === 'modal';
    const textInput = this.top.textInput;

    if (key.escape === true) {
      const closed = this.closeModal();
      return closed === null
        ? { kind: 'close', scope: 'page', restoredTarget: this.target }
        : { kind: 'close', scope: closed.kind, restoredTarget: closed.restoredTarget };
    }

    // Text fields own every printable character, including q, ?, Enter and Tab.
    if (textInput) {
      if (key.return === true) {
        return { kind: 'activate', targetId: this.target ?? 'field', modal };
      }
      if (key.tab === true) {
        return { kind: 'cycle', delta: key.shift === true ? -1 : 1 };
      }
      if (key.backspace === true || key.delete === true) return { kind: 'backspace' };
      if (event.input !== '' && !key.ctrl && !key.meta) {
        return { kind: 'text', text: event.input };
      }
      if (key.upArrow === true) return { kind: 'move', delta: -1 };
      if (key.downArrow === true) return { kind: 'move', delta: 1 };
      return null;
    }

    if (key.ctrl === true) {
      if (event.input.toLowerCase() === 'k' && !modal) return { kind: 'search' };
      return null;
    }

    if (key.tab === true) return { kind: 'cycle', delta: key.shift === true ? -1 : 1 };
    if (key.upArrow === true || event.input === 'k') return { kind: 'move', delta: -1 };
    if (key.downArrow === true || event.input === 'j') return { kind: 'move', delta: 1 };
    if (key.return === true) {
      return { kind: 'activate', targetId: this.target ?? 'content', modal };
    }

    if (event.input === '' ) return null;

    const accelerators = options.accelerators ?? [];
    if (accelerators.includes(event.input)) {
      return { kind: 'accelerator', key: event.input, modal };
    }

    if (modal) {
      // A modal swallows input it does not use: nothing leaks to the page.
      if (event.input === 'q') return { kind: 'close', scope: this.top.id, restoredTarget: null };
      return null;
    }

    if (event.input === '?') return { kind: 'help' };
    if (event.input === 'q') return { kind: 'quit' };

    const page = Number.parseInt(event.input, 10);
    if (isPrintable(event.input) && Number.isInteger(page) && page >= 1) {
      const last = options.lastPage ?? 7;
      if (page <= last) return { kind: 'navigate', index: page };
    }

    return null;
  }
}

/**
 * The key → owner table, exported as data so the conventions test can assert
 * that no key has two owners and no owner is missing.
 */
export const KEY_OWNERS: Readonly<Record<string, string>> = {
  esc: 'top-scope',
  tab: 'focus-cycle',
  'shift+tab': 'focus-cycle',
  up: 'focused-region',
  down: 'focused-region',
  j: 'focused-region',
  k: 'focused-region',
  enter: 'focused-control',
  printable: 'focused-field-or-registered-action',
  'ctrl+k': 'global-search',
  '?': 'global-help',
  q: 'global-quit',
  '1-7': 'global-route',
};
