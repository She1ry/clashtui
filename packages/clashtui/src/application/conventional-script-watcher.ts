/** Watch the active profile's convention-named script and reconcile changes. */

import { watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import { basename, dirname } from 'node:path';

import { redactConfigDiagnostic } from '../config/user-config.js';

export const DEFAULT_CONVENTIONAL_SCRIPT_POLL_MS = 2_000;
export const DEFAULT_CONVENTIONAL_SCRIPT_DEBOUNCE_MS = 200;

export type ConventionalScriptApplyState =
  | 'idle'
  | 'in_sync'
  | 'applied'
  | 'pending_restart'
  | 'pending_start'
  | 'failed';

export type ConventionalScriptApplyStage =
  | 'read'
  | 'build'
  | 'precheck'
  | 'apply'
  | 'conflict';

export interface ConventionalScriptApplyStatus {
  readonly profileId: string | null;
  readonly state: ConventionalScriptApplyState;
  readonly digest: string | null;
  readonly stage: ConventionalScriptApplyStage | null;
  readonly code: string | null;
  readonly message: string | null;
  readonly updatedAt: string | null;
}

export interface ConventionalScriptApplyResult {
  readonly state: Exclude<ConventionalScriptApplyState, 'idle' | 'in_sync'>;
  readonly digest?: string | null;
  readonly stage?: ConventionalScriptApplyStage | null;
  readonly code?: string | null;
  readonly message?: string | null;
}

export type ConventionalScriptPlan =
  | { readonly kind: 'none'; readonly signature: string }
  | {
      readonly kind: 'in_sync' | 'apply';
      readonly signature: string;
      readonly profileId: string;
      readonly digest: string | null;
    }
  | {
      readonly kind: 'failed';
      readonly signature: string;
      readonly profileId: string;
      readonly digest: string | null;
      readonly stage: ConventionalScriptApplyStage;
      readonly code: string;
      readonly message: string;
    };

export interface ConventionalScriptWatcherOptions {
  readonly userConfigPath: string;
  readonly pollMs?: number;
  readonly debounceMs?: number;
  readonly now?: () => Date;
  readonly inspect: () => ConventionalScriptPlan;
  readonly apply: (profileId: string) => Promise<ConventionalScriptApplyResult>;
}

function emptyStatus(profileId: string | null): ConventionalScriptApplyStatus {
  return {
    profileId,
    state: 'idle',
    digest: null,
    stage: null,
    code: null,
    message: null,
    updatedAt: null,
  };
}

function safeMessage(message: string | null | undefined): string | null {
  if (message === undefined || message === null || message === '') return null;
  return redactConfigDiagnostic(message).slice(0, 1024);
}

export class ConventionalScriptWatcher {
  readonly userConfigPath: string;

  private readonly pollMs: number;
  private readonly debounceMs: number;
  private readonly now: () => Date;
  private readonly inspect: ConventionalScriptWatcherOptions['inspect'];
  private readonly apply: ConventionalScriptWatcherOptions['apply'];
  private readonly statusByProfile = new Map<string, ConventionalScriptApplyStatus>();
  private watcher: FSWatcher | undefined;
  private pollTimer: NodeJS.Timeout | undefined;
  private debounceTimer: NodeJS.Timeout | undefined;
  private inFlight: Promise<ConventionalScriptApplyStatus | null> | undefined;
  private rerunRequested = false;
  private lastSignature: string | null = null;

  constructor(options: ConventionalScriptWatcherOptions) {
    this.userConfigPath = options.userConfigPath;
    this.pollMs = Math.max(250, options.pollMs ?? DEFAULT_CONVENTIONAL_SCRIPT_POLL_MS);
    this.debounceMs = Math.max(0, options.debounceMs ?? DEFAULT_CONVENTIONAL_SCRIPT_DEBOUNCE_MS);
    this.now = options.now ?? (() => new Date());
    this.inspect = options.inspect;
    this.apply = options.apply;
  }

  /** Watch sibling `.js` files and poll for filesystems that drop events. */
  start(): void {
    if (this.watcher !== undefined) return;
    try {
      this.watcher = watch(dirname(this.userConfigPath), (_event, filename) => {
        if (filename === null || filename.toString().endsWith('.js')) {
          this.scheduleCheck();
        }
      });
      this.watcher.on('error', () => {
        // Digest polling remains the correctness fallback.
      });
    } catch {
      // Directory watches are an optimization; keep polling if unsupported.
    }
    this.pollTimer = setInterval(() => this.scheduleCheck(), this.pollMs);
    this.pollTimer.unref?.();
    void this.checkNow();
  }

  async stop(): Promise<void> {
    this.watcher?.close();
    this.watcher = undefined;
    if (this.pollTimer !== undefined) clearInterval(this.pollTimer);
    if (this.debounceTimer !== undefined) clearTimeout(this.debounceTimer);
    this.pollTimer = undefined;
    this.debounceTimer = undefined;
    this.rerunRequested = false;
    await this.inFlight;
  }

  status(profileId: string): ConventionalScriptApplyStatus {
    return this.statusByProfile.get(profileId) ?? emptyStatus(profileId);
  }

  /** Deterministic entry point for startup and isolated acceptance tests. */
  checkNow(): Promise<ConventionalScriptApplyStatus | null> {
    if (this.inFlight !== undefined) {
      this.rerunRequested = true;
      return this.inFlight;
    }
    const pending = this.reconcileOnce().finally(() => {
      this.inFlight = undefined;
      if (this.rerunRequested) {
        this.rerunRequested = false;
        queueMicrotask(() => void this.checkNow());
      }
    });
    this.inFlight = pending;
    return pending;
  }

  private scheduleCheck(): void {
    if (this.debounceTimer !== undefined) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      void this.checkNow();
    }, this.debounceMs);
    this.debounceTimer.unref?.();
  }

  private reconcileOnce(): Promise<ConventionalScriptApplyStatus | null> {
    return (async () => {
      let plan: ConventionalScriptPlan;
      try {
        plan = this.inspect();
      } catch {
        this.lastSignature = 'inspection-failed';
        return null;
      }
      if (plan.kind === 'none') {
        this.lastSignature = plan.signature;
        return null;
      }
      const previous = this.status(plan.profileId);
      if (plan.kind === 'in_sync') {
        this.lastSignature = plan.signature;
        if (previous.state === 'applied' || previous.state === 'in_sync') return previous;
        if (previous.state === 'pending_start') return previous;
        const appliedAfterPending =
          previous.state === 'pending_restart' ||
          previous.state === 'failed';
        return this.saveStatus({
          profileId: plan.profileId,
          state: appliedAfterPending ? 'applied' : 'in_sync',
          digest: plan.digest,
          stage: null,
          code: null,
          message: appliedAfterPending ? 'the active generation now matches the script' : null,
        });
      }
      if (plan.signature === this.lastSignature) return previous;
      this.lastSignature = plan.signature;
      if (plan.kind === 'failed') {
        return this.saveStatus({
          profileId: plan.profileId,
          state: 'failed',
          digest: plan.digest,
          stage: plan.stage,
          code: plan.code,
          message: plan.message,
        });
      }
      try {
        const result = await this.apply(plan.profileId);
        return this.saveStatus({
          profileId: plan.profileId,
          state: result.state,
          digest: result.digest ?? plan.digest,
          stage: result.stage ?? null,
          code: result.code ?? null,
          message: safeMessage(result.message),
        });
      } catch (error) {
        const code = (error as { code?: unknown }).code;
        const conflictCodes = new Set([
          'revision_conflict',
          'live_pointer_changed',
          'invalid_precondition',
          'recovery_required',
        ]);
        return this.saveStatus({
          profileId: plan.profileId,
          state: 'failed',
          digest: plan.digest,
          stage: conflictCodes.has(String(code)) ? 'conflict' : 'build',
          code: typeof code === 'string' ? code : 'apply_failed',
          message: safeMessage(error instanceof Error ? error.message : String(error)),
        });
      }
    })();
  }

  private saveStatus(
    status: Omit<ConventionalScriptApplyStatus, 'updatedAt'>,
  ): ConventionalScriptApplyStatus {
    const value: ConventionalScriptApplyStatus = {
      ...status,
      message: safeMessage(status.message),
      updatedAt: this.now().toISOString(),
    };
    this.statusByProfile.set(status.profileId as string, value);
    return value;
  }
}
