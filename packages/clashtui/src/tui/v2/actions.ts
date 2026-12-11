/**
 * One action registry for buttons, footers, help, search and keys (task 1.6).
 *
 * The UI has exactly one description of an action. A visible control, the
 * context footer, the help overlay, the command search and a raw key press are
 * five projections of the same `ActionSpec`; only `invoke(id)` executes it.
 *
 * The spec also carries what the older table could not express:
 *
 * - `scope` so the same key (`Enter`, `/`, `x`) means one thing per page;
 * - `risk` so destructive actions are confirmed in one place, not per caller;
 * - `target` + `invocationKey` so a repeated request is matched to the first
 *   one instead of being submitted twice;
 * - `feedback` so the result lands next to the control that produced it.
 */

import { FocusController, type FocusCommand } from '../focus.js';
import { decideRisk, type RiskContext, type RiskDecision } from '../design/risk.js';

export type ActionRisk = 'immediate' | 'impact-aware' | 'destructive' | 'explicit-save';
export type ActionFeedback = 'inline' | 'details' | 'activity' | 'banner';

export interface ActionSpec {
  readonly id: string;
  readonly label: string;
  /** Page or `global`; keys are unique inside a scope, not across scopes. */
  readonly scope?: string;
  /** Primary accelerator shown next to the label. */
  readonly shortcut?: string;
  /** Every key that maps to this action. */
  readonly accelerators?: readonly string[];
  readonly enabled: boolean;
  readonly disabledReason?: string | null;
  readonly risk?: ActionRisk;
  /** Object identity the action operates on (profile id, node key, ...). */
  readonly target?: string | null;
  /** Overrides the derived `<id>::<target>` invocation key. */
  readonly invocationKey?: string;
  readonly feedback?: ActionFeedback;
  /** A visible control exists for this action. Required for every action. */
  readonly visible?: boolean;
  readonly run: () => void | Promise<void>;
}

export interface ActionView {
  readonly id: string;
  readonly label: string;
  /** First accelerator, kept for compatibility with the old projections. */
  readonly shortcut: string | null;
  readonly accelerator: string | null;
  readonly accelerators: readonly string[];
  readonly scope: string;
  readonly enabled: boolean;
  readonly disabledReason: string | null;
  readonly risk: ActionRisk;
  readonly target: string | null;
  readonly invocationKey: string;
  readonly feedback: ActionFeedback;
  readonly visible: boolean;
}

export interface InvokeResult {
  readonly invoked: boolean;
  readonly reason: string | null;
}

const GLOBAL_SCOPE = 'global';

export class ActionRegistry {
  private readonly actions = new Map<string, ActionSpec>();

  constructor(actions: readonly ActionSpec[] = []) {
    for (const action of actions) this.register(action);
    this.assertUniqueAccelerators();
  }

  register(action: ActionSpec): void {
    if (action.id === '') throw new Error('action id must not be empty');
    if (this.actions.has(action.id)) throw new Error(`duplicate action ${action.id}`);
    const risk = action.risk ?? 'immediate';
    const enabled = action.enabled;
    this.actions.set(action.id, {
      ...action,
      risk,
      enabled,
      visible: action.visible ?? true,
      scope: action.scope ?? GLOBAL_SCOPE,
      feedback: action.feedback ?? 'inline',
    });
    this.assertUniqueAccelerators();
  }

  /**
   * Re-stating an action (enable/disable as data arrives) is not a second
   * source of truth; it updates the one entry.
   */
  update(
    id: string,
    patch: Partial<Pick<ActionSpec, 'enabled' | 'disabledReason' | 'target' | 'label'>>,
  ): void {
    const current = this.actions.get(id);
    if (current === undefined) throw new Error(`unknown action ${id}`);
    this.actions.set(id, { ...current, ...patch });
  }

  get(id: string): ActionSpec | undefined {
    return this.actions.get(id);
  }

  private acceleratorsOf(action: ActionSpec): readonly string[] {
    const keys = [...(action.accelerators ?? [])];
    if (action.shortcut !== undefined && action.shortcut !== '' && !keys.includes(action.shortcut)) {
      keys.unshift(action.shortcut);
    }
    return keys;
  }

  /**
   * A key has one owner per scope. Global keys shadow nothing; two actions in
   * the same scope may not claim the same key.
   */
  private assertUniqueAccelerators(): void {
    const seen = new Map<string, string>();
    for (const action of this.actions.values()) {
      const scope = action.scope ?? GLOBAL_SCOPE;
      for (const key of this.acceleratorsOf(action)) {
        const id = `${scope}::${key}`;
        const owner = seen.get(id);
        if (owner !== undefined && owner !== action.id) {
          throw new Error(
            `accelerator ${JSON.stringify(key)} is already owned by ${owner} in scope ${scope}`,
          );
        }
        seen.set(id, action.id);
      }
    }
  }

  /** Accelerator collisions, as data, for the conventions test. */
  acceleratorConflicts(): readonly string[] {
    const seen = new Map<string, string>();
    const conflicts: string[] = [];
    for (const action of this.actions.values()) {
      const scope = action.scope ?? GLOBAL_SCOPE;
      for (const key of this.acceleratorsOf(action)) {
        const id = `${scope}::${key}`;
        const owner = seen.get(id);
        if (owner !== undefined && owner !== action.id) {
          conflicts.push(`${scope} ${key}: ${owner} and ${action.id}`);
        }
        seen.set(id, action.id);
      }
    }
    return conflicts;
  }

  private toView(action: ActionSpec): ActionView {
    const accelerators = this.acceleratorsOf(action);
    const target = action.target ?? null;
    return {
      id: action.id,
      label: action.label,
      shortcut: accelerators[0] ?? null,
      accelerator: accelerators[0] ?? null,
      accelerators,
      scope: action.scope ?? GLOBAL_SCOPE,
      enabled: action.enabled,
      disabledReason: action.enabled ? null : (action.disabledReason ?? null),
      risk: action.risk ?? 'immediate',
      target,
      invocationKey:
        action.invocationKey ?? `${action.id}::${target ?? ''}`,
      feedback: action.feedback ?? 'inline',
      visible: action.visible ?? true,
    };
  }

  list(scope?: string): readonly ActionView[] {
    const all = [...this.actions.values()];
    const filtered =
      scope === undefined
        ? all
        : all.filter((action) => (action.scope ?? GLOBAL_SCOPE) === scope);
    return filtered.map((action) => this.toView(action));
  }

  /** Global actions plus the ones that belong to the given page. */
  forScope(scope: string): readonly ActionView[] {
    return [...this.actions.values()]
      .filter((action) => {
        const owner = action.scope ?? GLOBAL_SCOPE;
        return owner === GLOBAL_SCOPE || owner === scope;
      })
      .map((action) => this.toView(action));
  }

  /** Every action must be reachable from a visible control. */
  hiddenActions(): readonly ActionView[] {
    return this.list().filter((action) => !action.visible);
  }

  /** Buttons for the focused context: focused first, then enabled, then rest. */
  buttons(
    scope: string,
    focusedId: string | null,
    options: { readonly limit?: number } = {},
  ): readonly (ActionView & { readonly focused: boolean })[] {
    const views = this.forScope(scope).filter((action) => action.visible);
    const ordered = [...views].sort((left, right) => {
      const score = (action: ActionView): number =>
        (action.id === focusedId ? 0 : 4) + (action.enabled ? 0 : 2);
      return score(left) - score(right);
    });
    const limit = options.limit ?? ordered.length;
    return ordered.slice(0, limit).map((action) => ({
      ...action,
      focused: action.id === focusedId,
    }));
  }

  footer(
    scope: string,
    focusedId: string | null,
    options: { readonly limit?: number } = {},
  ): readonly ActionView[] {
    const views = this.forScope(scope).filter((action) => action.visible);
    const focused = views.find((action) => action.id === focusedId);
    const enabled = views.filter((action) => action.enabled && action.id !== focusedId);
    const disabled = views.filter((action) => !action.enabled);
    const ordered = [...(focused === undefined ? [] : [focused]), ...enabled, ...disabled];
    return ordered.slice(0, options.limit ?? 4);
  }

  help(scope?: string): readonly ActionView[] {
    return scope === undefined ? this.list() : this.forScope(scope);
  }

  /** Search is pure: it never runs the matched action. */
  search(query: string, scope?: string): readonly (ActionView & { readonly focused: boolean })[] {
    const needle = query.trim().toLowerCase();
    const views = scope === undefined ? this.list() : this.forScope(scope);
    const matches =
      needle === ''
        ? views
        : views.filter(
            (action) =>
              action.label.toLowerCase().includes(needle) ||
              action.id.toLowerCase().includes(needle),
          );
    return matches.map((action, index) => ({ ...action, focused: index === 0 }));
  }

  /** Keys the current scope claims; the focus controller needs no knowledge. */
  acceleratorsFor(scope: string): readonly string[] {
    const keys = new Set<string>();
    for (const action of this.actions.values()) {
      const owner = action.scope ?? GLOBAL_SCOPE;
      if (owner !== GLOBAL_SCOPE && owner !== scope) continue;
      // A disabled action still owns its key so the press can explain why.
      for (const key of this.acceleratorsOf(action)) keys.add(key);
    }
    return [...keys];
  }

  /** One key, one action: the scope's own binding wins over a global one. */
  acceleratorOwner(key: string, scope: string): ActionView | null {
    const views = this.forScope(scope).filter((action) => action.accelerators.includes(key));
    const local = views.find((action) => action.scope === scope);
    return local ?? views[0] ?? null;
  }

  /**
   * Risk decision for one action (task 4.7). The registry owns the rule so a
   * page, a button and a key press cannot disagree about confirmation.
   */
  plan(id: string, context: RiskContext = {}): RiskDecision | null {
    const action = this.actions.get(id);
    if (action === undefined) return null;
    return decideRisk(
      {
        label: action.label,
        risk: action.risk ?? 'immediate',
        enabled: action.enabled,
        disabledReason: action.enabled ? null : (action.disabledReason ?? 'disabled'),
      },
      context,
    );
  }

  async invoke(id: string): Promise<InvokeResult> {
    const action = this.actions.get(id);
    if (action === undefined) return { invoked: false, reason: 'unknown action' };
    if (!action.enabled) {
      return { invoked: false, reason: action.disabledReason ?? 'disabled' };
    }
    await action.run();
    return { invoked: true, reason: null };
  }

  async invokeShortcut(
    shortcut: string,
    scope = GLOBAL_SCOPE,
  ): Promise<InvokeResult> {
    const owner = this.acceleratorOwner(shortcut, scope);
    if (owner === null) return { invoked: false, reason: 'no action for this shortcut' };
    return this.invoke(owner.id);
  }

  async invokeView(view: ActionView): Promise<InvokeResult> {
    return this.invoke(view.id);
  }
}

/**
 * Action runtime state, isolated by invocation key (task 4.5 groundwork).
 *
 * It only describes what the UI shows; the daemon operation remains the record
 * of truth. A second invocation of the same key joins the first.
 */
export type RuntimeState = 'waiting' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface ActionRuntime {
  readonly invocationKey: string;
  readonly actionId: string;
  readonly target: string | null;
  readonly state: RuntimeState;
  readonly stage: string | null;
  readonly startedAt: string;
  readonly elapsedMs: number;
  readonly operationId: string | null;
  readonly error: string | null;
  readonly cancellable: boolean;
}

export class ActionRuntimeMap {
  private readonly entries = new Map<string, ActionRuntime>();

  start(options: {
    readonly action: ActionView;
    readonly at: string;
    readonly stage?: string;
    readonly operationId?: string | null;
    readonly cancellable?: boolean;
  }): { readonly runtime: ActionRuntime; readonly joined: boolean } {
    const key = options.action.invocationKey;
    const existing = this.entries.get(key);
    if (existing !== undefined && (existing.state === 'waiting' || existing.state === 'running')) {
      return { runtime: existing, joined: true };
    }
    const runtime: ActionRuntime = {
      invocationKey: key,
      actionId: options.action.id,
      target: options.action.target,
      state: 'running',
      stage: options.stage ?? null,
      startedAt: options.at,
      elapsedMs: 0,
      operationId: options.operationId ?? null,
      error: null,
      cancellable: options.cancellable ?? false,
    };
    this.entries.set(key, runtime);
    return { runtime, joined: false };
  }

  settle(
    invocationKey: string,
    state: Exclude<RuntimeState, 'waiting' | 'running'>,
    details: { readonly error?: string | null; readonly elapsedMs?: number } = {},
  ): ActionRuntime | null {
    const current = this.entries.get(invocationKey);
    if (current === undefined) return null;
    const next: ActionRuntime = {
      ...current,
      state,
      error: details.error ?? null,
      elapsedMs: details.elapsedMs ?? current.elapsedMs,
    };
    this.entries.set(invocationKey, next);
    return next;
  }

  /** Successful entries fade; failures persist until retried or dismissed. */
  pruneSuccesses(nowMs: number, ttlMs = 5000): void {
    for (const [key, runtime] of this.entries) {
      if (runtime.state !== 'succeeded') continue;
      if (nowMs - Date.parse(runtime.startedAt) >= ttlMs) this.entries.delete(key);
    }
  }

  get(invocationKey: string): ActionRuntime | undefined {
    return this.entries.get(invocationKey);
  }

  running(): readonly ActionRuntime[] {
    return [...this.entries.values()].filter(
      (runtime) => runtime.state === 'running' || runtime.state === 'waiting',
    );
  }

  failures(): readonly ActionRuntime[] {
    return [...this.entries.values()].filter((runtime) => runtime.state === 'failed');
  }

  clear(invocationKey: string): void {
    this.entries.delete(invocationKey);
  }
}

/**
 * Legacy adapter over `FocusController` kept for the pre-redesign shell and its
 * tests. New code uses `FocusController` directly; behaviour here is only the
 * old three-state router (search open / modal open / pass through).
 */
export interface ModalState {
  readonly kind: string;
  readonly focusId: string;
}

export class InputRouter {
  private readonly controller: FocusController;
  private readonly rootId: string;
  searchQuery = '';
  searchOpen = false;

  constructor(rootFocus = 'root') {
    this.rootId = rootFocus;
    this.controller = new FocusController({ root: rootFocus });
  }

  /** Read-only view of the focused target, matching the old `FocusStack`. */
  get focus(): { readonly current: string; readonly depth: number } {
    return {
      current: this.controller.target ?? this.rootId,
      depth: this.controller.depth,
    };
  }

  get modal(): ModalState | null {
    const modal = this.controller.modal;
    if (modal === null) return null;
    return { kind: modal.kind, focusId: this.controller.target ?? modal.kind };
  }

  openModal(kind: string, focusId: string): void {
    if (this.controller.modal !== null) throw new Error('a modal is already open');
    this.controller.openModal(kind, { targetId: focusId });
  }

  closeModal(): void {
    this.controller.closeModal();
  }

  openSearch(): void {
    if (this.controller.modal !== null) return;
    this.searchOpen = true;
    this.searchQuery = '';
    this.controller.openModal('search', { targetId: 'search', textInput: true });
  }

  closeSearch(): void {
    this.searchOpen = false;
    this.searchQuery = '';
    if (this.controller.modal?.kind === 'search') this.controller.closeModal();
  }

  routeKey(event: Parameters<FocusController['decide']>[0]): 'handled' | 'pass' {
    if (this.controller.modal === null) return 'pass';
    const command: FocusCommand | null = this.controller.decide(event);
    if (command !== null) {
      if (command.kind === 'text') {
        this.searchQuery += command.text;
      } else if (command.kind === 'backspace') {
        this.searchQuery = this.searchQuery.slice(0, -1);
      } else if (command.kind === 'close') {
        this.searchOpen = false;
        this.searchQuery = '';
      }
    }
    return 'handled';
  }
}
