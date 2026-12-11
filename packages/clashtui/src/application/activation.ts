/**
 * Activation impact classification (task 4.1).
 *
 * Switching or refreshing a profile has one of five effects. The decision is
 * pure data: two prepared candidates (already validated or not) plus the core
 * state. Nothing here downloads a subscription, runs a script or writes state.
 *
 * The rule that keeps this safe: a plan may claim `reload` only when it can
 * compare the field that decides it (TUN). Missing, unreadable or unvalidated
 * input never degrades to `reload`; it degrades to `unknown`, which callers must
 * treat as requiring explicit confirmation.
 *
 * Ordering used by callers (least to most disruptive):
 *
 *     reload < pending_start < restart < unknown
 *
 * `blocked` is a separate outcome: the switch cannot be attempted at all.
 */

/** Stable codes the UI can map to text; never localized here. */
export type ActivationReasonCode =
  | 'unchanged'
  | 'ports_changed'
  | 'mode_changed'
  | 'tun_changed'
  | 'tun_unchanged'
  | 'core_stopped'
  | 'core_recovering'
  | 'core_state_unknown'
  | 'no_active_generation'
  | 'active_generation_missing'
  | 'active_generation_unreadable'
  | 'candidate_unverified'
  | 'candidate_invalid'
  | 'unknown_field';

export type ActivationEffect =
  | 'reload'
  | 'restart'
  | 'pending_start'
  | 'blocked'
  | 'unknown';

export interface ActivationReason {
  readonly code: ActivationReasonCode;
  /** Bounded, user-readable, free of configuration bodies and secrets. */
  readonly message: string;
}

export interface ActivationPlan {
  readonly effect: ActivationEffect;
  readonly reasons: readonly ActivationReason[];
  /** Concrete changes the user would see, e.g. `mixed port 7890 → 7891`. */
  readonly impacts: readonly string[];
}

/** The fields that decide how a candidate can be applied. */
export interface CandidateSummary {
  readonly validated: boolean;
  readonly tun: unknown;
  readonly mode: string | null;
  readonly ports: {
    readonly mixed: number | null;
    readonly port: number | null;
    readonly socks: number | null;
  };
}

export type ActiveGeneration =
  | { readonly kind: 'none' }
  | { readonly kind: 'present'; readonly candidate: CandidateSummary }
  | {
      readonly kind: 'unavailable';
      readonly reason: 'missing' | 'unreadable';
    };

export type TargetGeneration =
  | { readonly kind: 'present'; readonly candidate: CandidateSummary }
  | { readonly kind: 'invalid'; readonly reason: 'no_saved_generation' | 'unreadable' | 'invalid' };

export type CoreState = 'running' | 'stopped' | 'recovering' | 'unknown';

export interface ActivationInput {
  readonly active: ActiveGeneration;
  readonly target: TargetGeneration;
  readonly core: CoreState;
}

/** Risk ordering; `unknown` above `restart` keeps unsure cases cautious. */
const EFFECT_RISK: Readonly<Record<ActivationEffect, number>> = {
  reload: 0,
  pending_start: 1,
  restart: 2,
  unknown: 3,
  blocked: 4,
};

/** True when `left` is at least as disruptive as `right`. */
export function atLeastAsRisky(left: ActivationEffect, right: ActivationEffect): boolean {
  return EFFECT_RISK[left] >= EFFECT_RISK[right];
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function mapOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Extract the deciding fields from a parsed candidate. Unknown shapes keep
 * `null`/`undefined`, which the classifier treats as "cannot compare".
 */
export function summarizeCandidate(
  candidate: unknown,
  options: { readonly validated?: boolean } = {},
): CandidateSummary {
  const mapping = mapOf(candidate);
  const tun = mapping === null ? undefined : mapping['tun'];
  const mode = mapping === null ? null : mapping['mode'];
  return {
    validated: options.validated ?? true,
    tun,
    mode: typeof mode === 'string' ? mode : null,
    ports: {
      mixed: mapping === null ? null : numberOrNull(mapping['mixed-port']),
      port: mapping === null ? null : numberOrNull(mapping['port']),
      socks: mapping === null ? null : numberOrNull(mapping['socks-port']),
    },
  };
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function portImpact(
  label: string,
  before: number | null,
  after: number | null,
): string | null {
  if (before === after) return null;
  if (before === null && after === null) return null;
  return `${label} ${before === null ? 'unset' : String(before)} → ${after === null ? 'unset' : String(after)}`;
}

/**
 * Classify one switch/refresh. The first applicable rule wins; every rule that
 * contributed is reported so the UI can list the reasons instead of guessing.
 */
export function classifyActivation(input: ActivationInput): ActivationPlan {
  const reasons: ActivationReason[] = [];
  const impacts: string[] = [];

  if (input.target.kind === 'invalid') {
    const message =
      input.target.reason === 'no_saved_generation'
        ? 'the profile has no saved generation to activate'
        : input.target.reason === 'unreadable'
          ? 'the saved generation cannot be read'
          : 'the saved generation is not valid';
    return {
      effect: 'blocked',
      reasons: [{ code: 'candidate_invalid', message }],
      impacts,
    };
  }

  if (input.core === 'recovering') {
    return {
      effect: 'blocked',
      reasons: [
        {
          code: 'core_recovering',
          message: 'the core is recovering; a switch would lose the session',
        },
      ],
      impacts,
    };
  }

  if (input.core === 'stopped') {
    return {
      effect: 'pending_start',
      reasons: [
        {
          code: 'core_stopped',
          message: 'the core is stopped; the profile is saved and starts with the next service start',
        },
      ],
      impacts,
    };
  }

  if (input.core === 'unknown') {
    return {
      effect: 'unknown',
      reasons: [
        {
          code: 'core_state_unknown',
          message: 'the core state is unknown, so the effect cannot be predicted',
        },
      ],
      impacts,
    };
  }

  const target = input.target.candidate;
  if (!target.validated) {
    return {
      effect: 'unknown',
      reasons: [
        {
          code: 'candidate_unverified',
          message: 'the saved generation has not been validated; the reload cannot be proven',
        },
      ],
      impacts,
    };
  }

  if (input.active.kind === 'none') {
    return {
      effect: 'unknown',
      reasons: [
        {
          code: 'no_active_generation',
          message: 'no active generation is recorded; there is nothing to compare the reload against',
        },
      ],
      impacts,
    };
  }

  if (input.active.kind === 'unavailable') {
    return {
      effect: 'unknown',
      reasons: [
        {
          code:
            input.active.reason === 'missing'
              ? 'active_generation_missing'
              : 'active_generation_unreadable',
          message:
            input.active.reason === 'missing'
              ? 'the active generation is missing; the reload cannot be proven'
              : 'the active generation cannot be read; the reload cannot be proven',
        },
      ],
      impacts,
    };
  }

  const active = input.active.candidate;
  const tunSame = sameValue(active.tun, target.tun);
  if (!tunSame) {
    impacts.push(
      target.tun === undefined || target.tun === null
        ? 'TUN would be disabled'
        : 'TUN settings change and need a fresh core',
    );
    return {
      effect: 'restart',
      reasons: [
        {
          code: 'tun_changed',
          message: 'TUN settings changed; a reload cannot re-initialize the device',
        },
      ],
      impacts,
    };
  }
  reasons.push({ code: 'tun_unchanged', message: 'TUN settings are unchanged' });

  const changed: ActivationReasonCode[] = [];
  const mixedImpact = portImpact('mixed port', active.ports.mixed, target.ports.mixed);
  if (mixedImpact !== null) impacts.push(mixedImpact);
  const httpImpact = portImpact('http port', active.ports.port, target.ports.port);
  if (httpImpact !== null) impacts.push(httpImpact);
  const socksImpact = portImpact('socks port', active.ports.socks, target.ports.socks);
  if (socksImpact !== null) impacts.push(socksImpact);
  if (mixedImpact !== null || httpImpact !== null || socksImpact !== null) {
    changed.push('ports_changed');
  }

  if (!sameValue(active.mode, target.mode)) {
    impacts.push(`mode ${active.mode ?? 'unset'} → ${target.mode ?? 'unset'}`);
    changed.push('mode_changed');
  }

  if (changed.length === 0) {
    reasons.push({ code: 'unchanged', message: 'nothing visible changes; a reload applies it' });
  } else {
    for (const code of changed) {
      reasons.push({
        code,
        message:
          code === 'ports_changed'
            ? 'listening ports change; a reload applies them without restarting the core'
            : 'the controller mode changes; a reload applies it',
      });
    }
  }

  return { effect: 'reload', reasons, impacts };
}

/**
 * Convenience for the plan endpoint: active and target are the parsed
 * candidates, `null` meaning "no generation", and the target must have been
 * validated before a reload may be claimed.
 */
export function planFromCandidates(input: {
  readonly activeCandidate: unknown | null;
  readonly targetCandidate: unknown | null;
  readonly targetValidated: boolean;
  readonly core: CoreState;
}): ActivationPlan {
  return classifyActivation({
    active:
      input.activeCandidate === null
        ? { kind: 'none' }
        : { kind: 'present', candidate: summarizeCandidate(input.activeCandidate) },
    target:
      input.targetCandidate === null
        ? { kind: 'invalid', reason: 'no_saved_generation' }
        : {
            kind: 'present',
            candidate: summarizeCandidate(input.targetCandidate, {
              validated: input.targetValidated,
            }),
          },
    core: input.core,
  });
}
