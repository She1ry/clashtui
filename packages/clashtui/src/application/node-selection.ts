/**
 * Explicit node selection (design §6.2).
 *
 * Only a manually selectable group can be changed. The selection is verified by
 * reading the controller back, then saved with the profile revision captured
 * before the request. A config switch during the request makes the late result
 * stale instead of touching the new profile.
 */

import { unwrapProxyMap } from '../controller/client.js';
import type { AtomicIo } from '../config/atomic.js';
import { instancePaths } from '../config/instance.js';
import type { InstanceLockOptions } from '../config/publish-lock.js';
import {
  readStateV2,
  type StateV2,
} from '../config/state-v2.js';
import { SettingsService } from './settings.js';

export class NodeSelectionError extends Error {
  readonly code:
    | 'state_missing'
    | 'profile_not_found'
    | 'group_not_found'
    | 'not_selectable'
    | 'node_not_found'
    | 'selection_unverified'
    | 'selection_stale';
  constructor(code: NodeSelectionError['code'], message: string) {
    super(message);
    this.name = 'NodeSelectionError';
    this.code = code;
  }
}

export interface NodeSelectionDeps {
  readonly client: {
    getProxies(): Promise<Record<string, unknown>>;
    selectProxy(group: string, node: string): Promise<void>;
  };
  readonly now?: () => Date;
  readonly io?: AtomicIo;
  readonly lockOptions?: InstanceLockOptions;
}

export interface SelectNodeRequest {
  readonly profileId: string;
  readonly group: string;
  readonly node: string;
  readonly expectedRevision: number;
  readonly operationId: string;
}

export interface SelectNodeResult {
  readonly profileId: string;
  readonly group: string;
  readonly node: string;
  readonly verified: boolean;
  readonly state: StateV2;
}

function isMap(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Types that pick a node automatically and must not look manually settable. */
const AUTOMATIC_TYPES = new Set([
  'urltest',
  'url-test',
  'fallback',
  'loadbalance',
  'load-balance',
]);

function groupType(entry: Record<string, unknown>): string {
  const value = entry['type'];
  return typeof value === 'string' ? value.toLowerCase() : '';
}

function groupNodes(entry: Record<string, unknown>): readonly string[] {
  const all = entry['all'];
  const names: string[] = [];
  if (Array.isArray(all)) {
    for (const item of all) {
      if (typeof item === 'string') names.push(item);
      else if (isMap(item) && typeof item['name'] === 'string') {
        names.push(item['name'] as string);
      }
    }
  }
  if (names.length === 0) {
    const proxies = entry['proxies'];
    if (Array.isArray(proxies)) {
      for (const item of proxies) {
        if (typeof item === 'string') names.push(item);
        else if (isMap(item) && typeof item['name'] === 'string') {
          names.push(item['name'] as string);
        }
      }
    }
  }
  return names;
}

export class NodeSelectionService {
  readonly instanceRoot: string;
  private readonly deps: NodeSelectionDeps;

  constructor(instanceRoot: string, deps: NodeSelectionDeps) {
    this.instanceRoot = instanceRoot;
    this.deps = deps;
  }

  private state(): StateV2 {
    const state = readStateV2(instancePaths(this.instanceRoot).currentStateFile);
    if (state === undefined) {
      throw new NodeSelectionError(
        'state_missing',
        'authoritative state is missing',
      );
    }
    return state;
  }

  async select(input: SelectNodeRequest): Promise<SelectNodeResult> {
    const state = this.state();
    const profile = state.profiles[input.profileId];
    if (profile === undefined) {
      throw new NodeSelectionError(
        'profile_not_found',
        `profile ${input.profileId} is not present`,
      );
    }
    const settings = new SettingsService(this.instanceRoot, {
      ...(this.deps.now === undefined ? {} : { now: this.deps.now }),
      ...(this.deps.io === undefined ? {} : { io: this.deps.io }),
      ...(this.deps.lockOptions === undefined
        ? {}
        : { lockOptions: this.deps.lockOptions }),
    });
    // An inactive profile has no running groups to verify or change; only the
    // saved selection is recorded, and switching later applies it.
    if (state.activeProfileId !== input.profileId) {
      const committed = await settings.selectNode({
        profileId: input.profileId,
        group: input.group,
        node: input.node,
        expectedRevision: input.expectedRevision,
        operationId: input.operationId,
      });
      return {
        profileId: input.profileId,
        group: input.group,
        node: input.node,
        verified: false,
        state: committed.state,
      };
    }

    const before = unwrapProxyMap(await this.deps.client.getProxies());
    const entry = before[input.group];
    if (!isMap(entry)) {
      throw new NodeSelectionError(
        'group_not_found',
        `group ${JSON.stringify(input.group)} is not present`,
      );
    }
    const type = groupType(entry);
    if (AUTOMATIC_TYPES.has(type)) {
      throw new NodeSelectionError(
        'not_selectable',
        `group ${JSON.stringify(input.group)} is automatic (${type}) and cannot be set manually`,
      );
    }
    if (type !== 'selector' && type !== 'select') {
      throw new NodeSelectionError(
        'not_selectable',
        `group ${JSON.stringify(input.group)} is not a manual selector (${type || 'unknown'})`,
      );
    }
    const nodes = groupNodes(entry);
    if (!nodes.includes(input.node)) {
      throw new NodeSelectionError(
        'node_not_found',
        `node ${JSON.stringify(input.node)} is not a member of ${JSON.stringify(input.group)}`,
      );
    }

    const generationBefore = state.activeGenerationId;
    await this.deps.client.selectProxy(input.group, input.node);
    const after = unwrapProxyMap(await this.deps.client.getProxies());
    const current = after[input.group];
    if (!isMap(current) || current['now'] !== input.node) {
      throw new NodeSelectionError(
        'selection_unverified',
        `the controller did not report ${JSON.stringify(input.node)} as the current node`,
      );
    }

    const latest = this.state();
    if (
      latest.revision !== input.expectedRevision ||
      latest.activeGenerationId !== generationBefore
    ) {
      throw new NodeSelectionError(
        'selection_stale',
        'the configuration changed while the selection was being applied',
      );
    }
    let committed;
    try {
      committed = await settings.selectNode({
        profileId: input.profileId,
        group: input.group,
        node: input.node,
        expectedRevision: input.expectedRevision,
        operationId: input.operationId,
      });
    } catch (error) {
      if ((error as { code?: string }).code === 'revision_conflict') {
        throw new NodeSelectionError(
          'selection_stale',
          'the state revision changed while the selection was being applied',
        );
      }
      throw error;
    }
    return {
      profileId: input.profileId,
      group: input.group,
      node: input.node,
      verified: true,
      state: committed.state,
    };
  }
}
