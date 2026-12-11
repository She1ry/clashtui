/**
 * Risk policy in one place (task 4.7).
 *
 * Every action declares a risk; this module decides whether activating it may
 * run immediately, needs an explicit confirmation (Cancel focused) or is
 * blocked. Pages do not re-implement the rule, and a destructive action cannot
 * be opened with Confirm focused because the decision is produced here.
 *
 * | risk | decision |
 * | --- | --- |
 * | `immediate` | run |
 * | `impact-aware` | run for a proven reload; confirm for restart/unknown/pending start; block for a blocked plan |
 * | `destructive` | always confirm, Cancel focused |
 * | `explicit-save` | run only for an explicit Save; Esc/Cancel can never submit |
 */

import type { ActivationEffect } from '../../application/activation.js';

export type ActionRisk = 'immediate' | 'impact-aware' | 'destructive' | 'explicit-save';

export interface RiskContext {
  /** Effect from the activation plan, when the action switches profiles. */
  readonly activationEffect?: ActivationEffect;
  readonly impacts?: readonly string[];
  readonly reasons?: readonly string[];
  /** True only when the user activated the Save control itself. */
  readonly saveRequested?: boolean;
}

export type RiskDecision =
  | { readonly kind: 'run' }
  | {
      readonly kind: 'confirm';
      readonly defaultFocus: 'cancel';
      readonly title: string;
      readonly question: string;
      readonly confirmLabel: string;
      readonly impacts: readonly string[];
    }
  | { readonly kind: 'blocked'; readonly reason: string };

export interface RiskAction {
  readonly label: string;
  readonly risk: ActionRisk;
  readonly enabled: boolean;
  readonly disabledReason: string | null;
}

function confirm(
  action: RiskAction,
  question: string,
  impacts: readonly string[],
): RiskDecision {
  return {
    kind: 'confirm',
    defaultFocus: 'cancel',
    title: action.label,
    question,
    confirmLabel: action.label,
    impacts,
  };
}

export function decideRisk(action: RiskAction, context: RiskContext = {}): RiskDecision {
  if (!action.enabled) {
    return { kind: 'blocked', reason: action.disabledReason ?? 'disabled' };
  }

  switch (action.risk) {
    case 'immediate':
      return { kind: 'run' };

    case 'explicit-save':
      return context.saveRequested === true
        ? { kind: 'run' }
        : { kind: 'blocked', reason: `use ${action.label} to save` };

    case 'destructive':
      return confirm(action, 'This cannot be undone.', context.impacts ?? []);

    case 'impact-aware': {
      const impacts = context.impacts ?? [];
      const effect = context.activationEffect;
      if (effect === 'blocked') {
        return {
          kind: 'blocked',
          reason: (context.reasons ?? []).join('; ') || 'the activation plan is blocked',
        };
      }
      if (effect === 'reload') return { kind: 'run' };
      if (effect === 'pending_start') {
        return confirm(
          action,
          'The core is stopped: this is saved now and starts with the next service start.',
          impacts,
        );
      }
      if (effect === 'restart') {
        return confirm(action, 'This needs a core restart.', impacts);
      }
      // No plan, or an unknown plan: never run it without an explicit decision.
      return confirm(action, 'The effect is unknown; confirm before it is submitted.', impacts);
    }

    default:
      return { kind: 'blocked', reason: 'unknown risk' };
  }
}

/** True when activating this decision submits immediately. */
export function runsImmediately(decision: RiskDecision): boolean {
  return decision.kind === 'run';
}
