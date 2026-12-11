/** IPC-backed v2 TUI entry; reads and mutates only through the authenticated daemon. */

import * as React from 'react';
import { Box, Text, render, useApp, useInput } from 'ink';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { IpcClient } from '../../ipc/client.js';
import {
  controlSocketPath,
  controlTokenPath,
  instancePaths,
  readInstance,
  resolveRuntimeDir,
} from '../../config/instance.js';
import { IpcViewModel, type TuiSnapshot } from '../ipc-view-model.js';
import { AdaptiveShell, ShellState, type ShellView } from '../shell.js';
import { truncateDisplay } from '../ui.js';
import {
  ActivityPage,
  ActionBar,
  CommandPalette,
  ConnectionsPage,
  DoctorPage,
  HelpOverlay,
  InfoPage,
  InputPage,
  LogsPage,
  NodesPage,
  OverviewPage,
  ProfilesPage,
  type TuiDoctorCheck,
} from './components.js';
import {
  ActivityWorkflow,
  ConfigWorkflow,
  ConnectionsWorkflow,
  LogsWorkflow,
  NodeWorkflow,
  type ConnectionRow,
  type LatencyRow,
  type LogRow,
  type OperationView,
} from './workflows.js';
import type { LegacyActionView } from './components.js';
import { ActionRegistry } from './actions.js';
import {
  SHELL_FOOTER_ROWS,
  clampIndex,
  classifyOutcome,
  emptySelection,
  exitIpStale,
  filterRows,
  formatExitIp,
  focusIndex,
  selectView,
  type ExitIpRecord,
  type SelectionByView,
} from './view-state.js';

export interface V2TuiOptions {
  readonly instanceRoot: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

type NoticeTone = 'info' | 'success' | 'warning' | 'danger';

interface TuiAction {
  readonly id: string;
  readonly label: string;
  /** First entry is the label shown in help/palette; all of them route to run(). */
  readonly shortcuts: readonly string[];
  readonly enabled: boolean;
  readonly disabledReason: string | null;
  readonly run: () => void;
  /** May run while another task is in flight (cancellation must never wait). */
  readonly concurrent?: boolean;
}

type Overlay =
  | { readonly kind: 'help'; readonly selected: number }
  | {
      readonly kind: 'input';
      readonly title: string;
      readonly prompt: string;
      readonly value: string;
      readonly onSubmit: (value: string) => void;
    }
  | { readonly kind: 'command'; readonly query: string; readonly selected: number }
  | {
      readonly kind: 'detail';
      readonly title: string;
      readonly lines: readonly string[];
      readonly selected: number;
    };

/**
 * Page routing table. Phase 4 (task 4.8) replaces this with the shared
 * `ActionRegistry` route table; the baseline test pins the current mapping so
 * the migration is deliberate.
 */
export const VIEW_KEYS: Readonly<Record<string, ShellView>> = {
  '1': 'overview',
  '2': 'proxies',
  '3': 'profiles',
  '4': 'connections',
  '5': 'logs',
  '6': 'activity',
  '7': 'system',
};

/**
 * Footer hint for the legacy shell. The script/schedule letter keys are retired
 * (task 4.8): those actions are reachable from the command search until the new
 * Profiles screen provides visible controls.
 */
export const SHORTCUT_HINT =
  '1-7 pages · j/k move · Enter action · / filter · o sort · t test · e exit IP · l log level · C-k commands (script/schedule) · ? help · q quit';

function summaryStatus(snapshot: TuiSnapshot): {
  active: string | null;
  revision: number;
  pending: number;
} {
  const status = (snapshot.status ?? {}) as Record<string, unknown>;
  const state = (status['state'] ?? {}) as Record<string, unknown>;
  return {
    active: typeof state['activeProfileId'] === 'string' ? state['activeProfileId'] : null,
    revision: typeof state['revision'] === 'number' ? state['revision'] : 0,
    pending:
      typeof (status['daemon'] as Record<string, unknown> | undefined)?.[
        'pendingOperations'
      ] === 'number'
        ? ((status['daemon'] as Record<string, unknown>)['pendingOperations'] as number)
        : 0,
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function nodeRows(workflow: NodeWorkflow): readonly LatencyRow[] {
  return workflow.targets().map((target) =>
    workflow.results.get(target.key) ?? {
      key: target.key,
      name: target.name,
      delayMs: null,
      status: 'untested' as const,
    },
  );
}

function expandPath(value: string): string {
  return value.startsWith('~/') ? join(homedir(), value.slice(2)) : resolve(value);
}

interface DoctorReport {
  readonly checks?: readonly TuiDoctorCheck[];
}

const TONE_COLOR: Readonly<Record<NoticeTone, 'green' | 'yellow' | 'red' | null>> = {
  info: null,
  success: 'green',
  warning: 'yellow',
  danger: 'red',
};

export interface V2AppProps {
  readonly client: IpcClient;
  /** Terminal size override for tests; production reads `process.stdout`. */
  readonly columns?: number;
  readonly rows?: number;
  readonly onQuit?: () => void;
}

export function V2App(props: V2AppProps): React.ReactElement {
  const { exit } = useApp();
  const viewModel = React.useMemo(() => new IpcViewModel(props.client), [props.client]);
  const nodes = React.useMemo(() => new NodeWorkflow(props.client), [props.client]);
  const activity = React.useMemo(() => new ActivityWorkflow(props.client), [props.client]);
  const config = React.useMemo(() => new ConfigWorkflow(props.client), [props.client]);
  const connections = React.useMemo(() => new ConnectionsWorkflow(props.client), [props.client]);
  const logs = React.useMemo(() => new LogsWorkflow(props.client), [props.client]);
  const [snapshot, setSnapshot] = React.useState(viewModel.snapshot);
  const [view, setView] = React.useState<ShellView>('profiles');
  const [selection, setSelection] = React.useState<SelectionByView>(emptySelection);
  const [mode, setMode] = React.useState('rule');
  const [proxyGroups, setProxyGroups] = React.useState<readonly string[]>([]);
  const [proxyRows, setProxyRows] = React.useState<readonly LatencyRow[]>([]);
  const [operationRows, setOperationRows] = React.useState<readonly OperationView[]>([]);
  const [connectionRows, setConnectionRows] = React.useState<readonly ConnectionRow[]>([]);
  const [logRows, setLogRows] = React.useState<readonly LogRow[]>([]);
  const [logFilter, setLogFilter] = React.useState('');
  const [logsProblem, setLogsProblem] = React.useState<string | null>(null);
  const [runtimeTun, setRuntimeTun] = React.useState<string | null>(null);
  const [runtimeMixedPort, setRuntimeMixedPort] = React.useState<number | null>(null);
  const [exitRecord, setExitRecord] = React.useState<ExitIpRecord | null>(null);
  const [doctorChecks, setDoctorChecks] = React.useState<readonly TuiDoctorCheck[]>([]);
  const [auxError, setAuxError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<{ readonly text: string; readonly tone: NoticeTone } | null>(null);
  const [task, setTask] = React.useState<{ readonly label: string; readonly startedAt: number } | null>(null);
  const taskRef = React.useRef<{ readonly label: string; readonly startedAt: number } | null>(null);
  const [elapsedMs, setElapsedMs] = React.useState(0);
  const [overlay, setOverlay] = React.useState<Overlay | null>(null);
  const [activityDetail, setActivityDetail] = React.useState(false);
  const [nodeFilter, setNodeFilter] = React.useState('');
  const [scriptAssetId, setScriptAssetId] = React.useState<string | null>(null);
  const [size, setSize] = React.useState({
    columns: props.columns ?? process.stdout.columns ?? 100,
    rows: props.rows ?? process.stdout.rows ?? 30,
  });

  const loadAux = React.useCallback(async () => {
    let problem: string | null = null;
    const settle = async <T,>(fn: () => Promise<T>): Promise<T | null> => {
      try {
        return await fn();
      } catch (error) {
        problem ??= messageOf(error);
        return null;
      }
    };

    const modeResult = await settle(() =>
      props.client.request<{ readonly mode?: string }>('GET', '/v1/app/mode'),
    );
    if (typeof modeResult?.mode === 'string') setMode(modeResult.mode);

    const runtime = await settle(() =>
      props.client.request<{
        readonly tun?: { readonly enable?: boolean } | null;
        readonly mixedPort?: number | null;
      }>('GET', '/v1/app/runtime'),
    );
    if (runtime !== null) {
      setRuntimeTun(runtime.tun?.enable === true ? 'on' : runtime.tun?.enable === false ? 'off' : 'unknown');
      setRuntimeMixedPort(typeof runtime.mixedPort === 'number' ? runtime.mixedPort : null);
    }

    const groups = await settle(() => nodes.load());
    if (groups !== null) {
      if (groups.ok) {
        setProxyGroups(groups.data);
        setProxyRows(nodeRows(nodes));
      } else {
        problem ??= groups.error.message;
      }
    }

    const operationResult = await settle(() => activity.load());
    if (operationResult !== null) {
      if (operationResult.ok) setOperationRows(operationResult.data);
      else problem ??= operationResult.error.message;
    }

    const connectionResult = await settle(() => connections.load());
    if (connectionResult !== null) {
      if (connectionResult.ok) setConnectionRows(connectionResult.data);
      else problem ??= connectionResult.error.message;
    }

    const doctor = await settle(() =>
      props.client.request<DoctorReport>('GET', '/v1/app/doctor'),
    );
    if (doctor !== null && Array.isArray(doctor.checks)) {
      setDoctorChecks(
        doctor.checks.filter(
          (check): check is TuiDoctorCheck =>
            typeof check === 'object' &&
            check !== null &&
            typeof (check as TuiDoctorCheck).id === 'string' &&
            typeof (check as TuiDoctorCheck).status === 'string' &&
            typeof (check as TuiDoctorCheck).summary === 'string',
        ),
      );
    }

    setAuxError(problem);
  }, [activity, connections, nodes, props.client]);

  const refresh = React.useCallback(async () => {
    await viewModel.load();
    await loadAux();
  }, [loadAux, viewModel]);

  const loadLogs = React.useCallback(async () => {
    const result = await logs.load(logFilter);
    if (result.ok) {
      setLogRows(result.data);
      setLogsProblem(logs.streamError);
    } else {
      // Keep the last good rows, but never present them as a live empty list.
      setLogsProblem(`${result.error.code}: ${result.error.message}`);
    }
  }, [logFilter, logs]);

  const finishTask = React.useCallback(() => {
    taskRef.current = null;
    setTask(null);
  }, []);

  const runAction = React.useCallback(
    async (
      label: string,
      action: () => Promise<unknown>,
      options: { readonly concurrent?: boolean } = {},
    ) => {
      const running = taskRef.current;
      if (running !== null && options.concurrent !== true) {
        // Never drop a key silently: say which task is still in the way.
        setNotice({
          text: `${label}: ${running.label} is still running`,
          tone: 'warning',
        });
        return;
      }
      const alreadyRunning = running !== null;
      if (!alreadyRunning) {
        const started = { label, startedAt: Date.now() };
        taskRef.current = started;
        setTask(started);
      }
      setNotice({ text: `${label}…`, tone: 'info' });
      try {
        const detail = await action();
        // A resolved request can still carry a business failure.
        const verdict = classifyOutcome(detail);
        const message =
          typeof detail === 'string'
            ? detail
            : verdict.message ?? `${label}: ok`;
        setNotice({ text: `${label}: ${message}`, tone: verdict.tone });
        await refresh();
      } catch (error) {
        setNotice({ text: `${label}: ${messageOf(error)}`, tone: 'danger' });
      } finally {
        if (!alreadyRunning) finishTask();
      }
    },
    [finishTask, refresh],
  );

  React.useEffect(() => {
    const unsubscribe = viewModel.subscribe(setSnapshot);
    void refresh();
    const timer = setInterval(() => void refresh(), 5_000);
    const resize = () => setSize({
      columns: process.stdout.columns ?? 100,
      rows: process.stdout.rows ?? 30,
    });
    process.stdout.on('resize', resize);
    return () => {
      unsubscribe();
      clearInterval(timer);
      process.stdout.off('resize', resize);
    };
  }, [refresh, viewModel]);

  React.useEffect(() => {
    if (view !== 'logs') return;
    void loadLogs();
    const timer = setInterval(() => void loadLogs(), 2_000);
    return () => clearInterval(timer);
  }, [loadLogs, view]);

  React.useEffect(() => {
    if (task === null) {
      setElapsedMs(0);
      return undefined;
    }
    const startedAt = task.startedAt;
    setElapsedMs(Date.now() - startedAt);
    const timer = setInterval(() => setElapsedMs(Date.now() - startedAt), 500);
    return () => clearInterval(timer);
  }, [task]);

  const status = summaryStatus(snapshot);
  const profiles = snapshot.profiles.map((profile) => ({
    ...profile,
    active: profile.active ?? (profile.savedGenerationId === null ? 'saved' : 'applied'),
    overrideKind: 'none',
    settings: {},
  }));
  const visibleProxyRows = filterRows(proxyRows, nodeFilter);
  const listLength =
    view === 'profiles'
      ? snapshot.profiles.length
      : view === 'proxies'
        ? visibleProxyRows.length
        : view === 'activity'
          ? operationRows.length
          : view === 'connections'
            ? connectionRows.length
            : view === 'logs'
              ? logRows.length
              : 0;
  const selected = clampIndex(selection[view], listLength);
  const selectedProfile = snapshot.profiles[selected];
  const selectedProxy = visibleProxyRows[selected];
  const activeGeneration =
    snapshot.profiles.find((profile) => profile.profileId === status.active)?.savedGenerationId ??
    null;
  const setSelected = (index: number): void => {
    setSelection((previous) => selectView(previous, view, index));
  };
  const moveSelection = (delta: number): void => {
    setSelected(clampIndex(selected + delta, listLength));
  };

  const ask = (title: string, prompt: string, onSubmit: (value: string) => void): void => {
    setOverlay({ kind: 'input', title, prompt, value: '', onSubmit });
  };

  const announce = (text: string, tone: NoticeTone): void => {
    setNotice({ text, tone });
  };

  const promptSchedule = (): void => {
    if (selectedProfile === undefined) return;
    const profileId = selectedProfile.profileId;
    ask('Schedule', 'interval seconds (300..604800)', (value) => {
      config.setScheduleDraft(value);
      void runAction('save schedule', async () => {
        const result = await config.saveSchedule(profileId);
        if (!result.ok) throw new Error(result.error.message);
        config.scheduleDraft = '';
        return `schedule saved: ${value}s`;
      });
    });
  };

  const promptScriptImport = (): void => {
    if (selectedProfile === undefined) return;
    const profileId = selectedProfile.profileId;
    ask('Import script', 'absolute path to a script or bundle', (value) => {
      void runAction('import script', async () => {
        const bytes = readFileSync(expandPath(value));
        const result = await config.importScript(profileId, bytes);
        if (!result.ok) throw new Error(result.error.message);
        setScriptAssetId(result.data.assetId);
        return `imported ${result.data.assetId}`;
      });
    });
  };

  const showProfileDetail = (): void => {
    if (selectedProfile === undefined) return;
    void runAction('profile detail', async () => {
      const result = await config.detail(selectedProfile.profileId);
      if (!result.ok) throw new Error(result.error.message);
      const detail = result.data;
      setOverlay({
        kind: 'detail',
        title: `Profile · ${detail.name}`,
        selected: 0,
        lines: [
          `id: ${detail.profileId}`,
          `source: ${detail.sourceKind}`,
          `state: ${detail.active}`,
          `generation: ${detail.savedGenerationId ?? 'none'}`,
          `override: ${detail.overrideKind}`,
          `schedule: ${detail.scheduleEnabled ? (detail.nextDueAt ?? 'enabled') : 'disabled'}`,
          `next due: ${detail.nextDueAt ?? 'none'}`,
        ],
      });
      return 'detail loaded';
    });
  };

  const switchProfile = (): void => {
    if (selectedProfile === undefined) return;
    void runAction('use profile', async () => {
      const result = await config.switchProfile(selectedProfile.profileId);
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    });
  };

  const listOverrides = (): void => {
    if (selectedProfile === undefined) return;
    void runAction('list overrides', async () => {
      const result = await config.overrides(selectedProfile.profileId);
      if (!result.ok) throw new Error(result.error.message);
      setOverlay({
        kind: 'detail',
        title: `Scripts · ${selectedProfile.name}`,
        selected: 0,
        lines: [
          `binding: ${JSON.stringify(result.data.binding)}`,
          ...result.data.assets.map((asset, index) =>
            `${String(index + 1)}. ${String(asset['assetId'] ?? '')} ${String(asset['kind'] ?? '')} ${String(asset['entryName'] ?? '')}`,
          ),
          'press u to bind an asset id',
        ],
      });
      return 'overrides listed';
    });
  };

  const bindScript = (): void => {
    if (selectedProfile === undefined) return;
    const profileId = selectedProfile.profileId;
    ask('Bind script', 'asset id from the override list', (value) => {
      setScriptAssetId(value);
      void runAction('bind script', async () => {
        config.setScriptDraft(value);
        const result = await config.applyScript(profileId);
        if (!result.ok) throw new Error(result.error.message);
        setScriptAssetId(null);
        return 'script bound';
      });
    });
  };

  const refreshProfile = (): void => {
    if (selectedProfile === undefined) return;
    void runAction('refresh profile', () =>
      props.client.request(
        'POST',
        `/v1/app/profiles/${encodeURIComponent(selectedProfile.profileId)}/refresh`,
        {},
      ),
    );
  };

  const selectNode = (): void => {
    if (selectedProxy === undefined) return;
    nodes.focus(selectedProxy.key);
    void runAction('select node', async () => {
      const result = await nodes.select();
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    });
  };

  const testGroup = (): void => {
    void runAction('test group', async () => {
      const result = await nodes.test(activeGeneration);
      if (!result.ok) throw new Error(result.error.message);
      setProxyRows(nodeRows(nodes));
      return `tested ${String(result.data.filter((row) => row.status !== 'untested').length)} nodes`;
    });
  };

  const cycleGroup = (direction: 1 | -1): void => {
    if (proxyGroups.length === 0) return;
    const index = Math.max(0, proxyGroups.indexOf(nodes.group));
    const next = (index + direction + proxyGroups.length) % proxyGroups.length;
    const group = proxyGroups[next] as string;
    void runAction(`group ${group}`, async () => {
      await nodes.setGroup(group);
      setProxyRows(nodeRows(nodes));
      setSelected(0);
      return `group: ${group}`;
    });
  };

  const toggleSort = (): void => {
    // Sorting must keep the same object focused, so the index is resolved in the
    // list that is actually on screen (the filtered one).
    const key = selectedProxy?.key ?? null;
    nodes.sort = nodes.sort === 'name' ? 'latency' : 'name';
    const rows = nodeRows(nodes);
    setProxyRows(rows);
    setSelected(focusIndex(filterRows(rows, nodeFilter), key));
    announce(`sort: ${nodes.sort}`, 'info');
  };

  const checkExit = (): void => {
    void runAction('exit IP', async () => {
      const result = await nodes.checkExit();
      if (!result.ok) throw new Error(result.error.message);
      const shown = JSON.stringify(result.data);
      setExitRecord({
        value: shown,
        checkedAt: new Date().toISOString(),
        generationId: activeGeneration,
        revision: status.revision,
      });
      return `exit IP: ${shown}`;
    });
  };

  const toggleMode = (): void => {
    const order = ['rule', 'global', 'direct'];
    const next = order[(order.indexOf(mode) + 1) % order.length] as string;
    void runAction(`mode ${next}`, () =>
      props.client.request('POST', '/v1/app/mode', { mode: next }),
    );
  };

  const closeConnection = (): void => {
    if (connectionRows.length === 0) return;
    connections.focus(selected);
    void runAction('close connection', async () => {
      const result = await connections.closeSelected();
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    });
  };

  // One table drives the command palette, the help overlay and every key.
  const go = (next: ShellView) => () => setView(next);

  const actions: readonly TuiAction[] = [
    { id: 'go-overview', label: 'Go to overview', shortcuts: ['1'], enabled: true, disabledReason: null, run: go('overview') },
    { id: 'go-proxies', label: 'Go to proxies', shortcuts: ['2'], enabled: true, disabledReason: null, run: go('proxies') },
    { id: 'go-profiles', label: 'Go to profiles', shortcuts: ['3'], enabled: true, disabledReason: null, run: go('profiles') },
    { id: 'go-connections', label: 'Go to connections', shortcuts: ['4'], enabled: true, disabledReason: null, run: go('connections') },
    { id: 'go-logs', label: 'Go to logs', shortcuts: ['5'], enabled: true, disabledReason: null, run: go('logs') },
    { id: 'go-activity', label: 'Go to activity', shortcuts: ['6'], enabled: true, disabledReason: null, run: go('activity') },
    { id: 'go-system', label: 'Go to system', shortcuts: ['7'], enabled: true, disabledReason: null, run: go('system') },
    {
      id: 'profile-use',
      label: 'Use selected profile',
      shortcuts: ['Enter'],
      enabled: view === 'profiles' && selectedProfile !== undefined,
      disabledReason: view === 'profiles' ? 'select a profile first' : 'profiles page only',
      run: switchProfile,
    },
    {
      id: 'profile-refresh',
      label: 'Refresh selected profile',
      shortcuts: ['f'],
      enabled: view === 'profiles' && selectedProfile !== undefined,
      disabledReason: view === 'profiles' ? 'select a profile first' : 'profiles page only',
      run: refreshProfile,
    },
    {
      id: 'profile-detail',
      label: 'Show profile detail',
      shortcuts: ['d'],
      enabled: view === 'profiles' && selectedProfile !== undefined,
      disabledReason: view === 'profiles' ? 'select a profile first' : 'profiles page only',
      run: showProfileDetail,
    },
    {
      id: 'schedule-set',
      label: 'Set profile schedule',
      shortcuts: [],
      enabled: view === 'profiles' && selectedProfile !== undefined,
      disabledReason: view === 'profiles' ? 'select a profile first' : 'profiles page only',
      run: promptSchedule,
    },
    {
      id: 'schedule-disable',
      label: 'Disable profile schedule',
      shortcuts: [],
      enabled: view === 'profiles' && selectedProfile !== undefined,
      disabledReason: view === 'profiles' ? 'select a profile first' : 'profiles page only',
      run: () => {
        if (selectedProfile === undefined) return;
        void runAction('disable schedule', async () => {
          const result = await config.disableSchedule(selectedProfile.profileId);
          if (!result.ok) throw new Error(result.error.message);
          config.scheduleDraft = '';
          return 'schedule disabled';
        });
      },
    },
    {
      id: 'script-import',
      label: 'Import script file',
      shortcuts: [],
      enabled: view === 'profiles' && selectedProfile !== undefined,
      disabledReason: view === 'profiles' ? 'select a profile first' : 'profiles page only',
      run: promptScriptImport,
    },
    {
      id: 'script-list',
      label: 'List override assets',
      shortcuts: [],
      enabled: view === 'profiles' && selectedProfile !== undefined,
      disabledReason: view === 'profiles' ? 'select a profile first' : 'profiles page only',
      run: listOverrides,
    },
    {
      id: 'script-select',
      label: 'Bind script asset id',
      shortcuts: [],
      enabled: view === 'profiles' && selectedProfile !== undefined,
      disabledReason: view === 'profiles' ? 'select a profile first' : 'profiles page only',
      run: bindScript,
    },
    {
      id: 'script-preview',
      label: 'Preview current script',
      shortcuts: [],
      enabled: view === 'profiles' && selectedProfile !== undefined,
      disabledReason: view === 'profiles' ? 'select a profile first' : 'profiles page only',
      run: () => {
        if (selectedProfile === undefined) return;
        void runAction('preview script', async () => {
          const result = await config.previewScript(selectedProfile.profileId, false, scriptAssetId ?? undefined);
          if (!result.ok) throw new Error(result.error.message);
          return `preview: ${config.preview?.note ?? 'ok'}`;
        });
      },
    },
    {
      id: 'script-apply',
      label: 'Apply imported script',
      shortcuts: [],
      enabled: view === 'profiles' && selectedProfile !== undefined && scriptAssetId !== null,
      disabledReason: scriptAssetId === null ? 'import a script first' : 'profiles page only',
      run: () => {
        if (selectedProfile === undefined || scriptAssetId === null) return;
        void runAction('apply script', async () => {
          config.setScriptDraft(scriptAssetId);
          const result = await config.applyScript(selectedProfile.profileId);
          if (!result.ok) throw new Error(result.error.message);
          setScriptAssetId(null);
          return 'script bound';
        });
      },
    },
    {
      id: 'script-disable',
      label: 'Disable script binding',
      shortcuts: [],
      enabled: view === 'profiles' && selectedProfile !== undefined,
      disabledReason: view === 'profiles' ? 'select a profile first' : 'profiles page only',
      run: () => {
        if (selectedProfile === undefined) return;
        void runAction('disable script', async () => {
          // Slot-scoped: the plain override and the mixin stay bound.
          const result = await config.disableScript(selectedProfile.profileId);
          if (!result.ok) throw new Error(result.error.message);
          setScriptAssetId(null);
          return 'script disabled';
        });
      },
    },
    {
      id: 'node-select',
      label: 'Select focused node',
      shortcuts: ['Enter'],
      enabled: view === 'proxies' && selectedProxy !== undefined,
      disabledReason: view === 'proxies' ? 'select a node first' : 'proxies page only',
      run: selectNode,
    },
    {
      id: 'node-test',
      label: 'Test current group',
      shortcuts: ['t'],
      enabled: view === 'proxies',
      disabledReason: 'proxies page only',
      run: testGroup,
    },
    {
      id: 'node-filter',
      label: 'Filter nodes',
      shortcuts: ['/'],
      enabled: view === 'proxies',
      disabledReason: 'proxies page only',
      run: () => {
        ask('Filter nodes', 'case-insensitive name', (value) => {
          setNodeFilter(value);
          // Keep the focused node when it survives the filter.
          setSelected(focusIndex(filterRows(nodeRows(nodes), value), selectedProxy?.key ?? null));
        });
      },
    },
    {
      id: 'node-sort',
      label: 'Toggle node sort',
      shortcuts: ['o'],
      enabled: view === 'proxies',
      disabledReason: 'proxies page only',
      run: toggleSort,
    },
    {
      id: 'node-group',
      label: 'Next node group',
      shortcuts: [']'],
      enabled: view === 'proxies' && proxyGroups.length > 1,
      disabledReason: 'more than one group is required',
      run: () => cycleGroup(1),
    },
    {
      id: 'node-group-previous',
      label: 'Previous node group',
      shortcuts: ['['],
      enabled: view === 'proxies' && proxyGroups.length > 1,
      disabledReason: 'more than one group is required',
      run: () => cycleGroup(-1),
    },
    {
      id: 'exit-ip',
      label: 'Check exit IP',
      shortcuts: ['e'],
      enabled: view === 'proxies',
      disabledReason: 'proxies page only',
      run: checkExit,
    },
    {
      id: 'activity-detail',
      label: 'Toggle operation detail',
      shortcuts: ['Enter'],
      enabled: view === 'activity' && operationRows.length > 0,
      disabledReason: view === 'activity' ? 'no operation to inspect' : 'activity page only',
      run: () => {
        activity.focus(selected);
        setActivityDetail((value) => !value);
      },
    },
    {
      id: 'activity-detail-close',
      label: 'Close operation detail',
      shortcuts: ['Esc'],
      enabled: view === 'activity' && activityDetail,
      disabledReason: 'no detail is open',
      run: () => setActivityDetail(false),
    },
    {
      id: 'activity-cancel',
      label: 'Cancel selected operation',
      shortcuts: ['c'],
      enabled: view === 'activity' && operationRows.length > 0,
      disabledReason: 'activity page with an operation required',
      concurrent: true,
      run: () => {
        activity.focus(selected);
        // Cancelling a running task must not wait for the global task slot.
        void runAction(
          'cancel operation',
          async () => {
            const result = await activity.cancel();
            if (!result.ok) throw new Error(result.error.message);
            return result.data;
          },
          { concurrent: true },
        );
      },
    },
    {
      id: 'connection-close',
      label: 'Close selected connection',
      shortcuts: ['x', 'Enter'],
      enabled: view === 'connections' && connectionRows.length > 0,
      disabledReason: 'connections page with a row required',
      run: closeConnection,
    },
    {
      id: 'connection-close-all',
      label: 'Close all connections',
      shortcuts: ['X'],
      enabled: view === 'connections' && connectionRows.length > 0,
      disabledReason: 'connections page with rows required',
      run: () => {
        void runAction('close all connections', async () => {
          const result = await connections.closeAll();
          if (!result.ok) throw new Error(result.error.message);
          return 'all connections closed';
        });
      },
    },
    {
      id: 'logs-filter',
      label: 'Filter controller logs',
      shortcuts: ['/'],
      enabled: view === 'logs',
      disabledReason: 'logs page only',
      run: () => {
        ask('Filter logs', 'case-insensitive text', (value) => {
          setLogFilter(value);
          setSelected(0);
        });
      },
    },
    {
      id: 'logs-clear',
      label: 'Clear log buffer',
      shortcuts: ['c'],
      enabled: view === 'logs',
      disabledReason: 'logs page only',
      run: () => {
        void runAction('clear logs', async () => {
          const result = await logs.clear();
          if (!result.ok) throw new Error(result.error.message);
          setLogRows([]);
          return 'logs cleared';
        });
      },
    },
    {
      id: 'logs-level',
      label: 'Set controller log level',
      shortcuts: ['l'],
      enabled: view === 'logs',
      disabledReason: 'logs page only',
      run: () => {
        ask('Log level', 'debug, info, warning, error or silent', (value) => {
          void runAction('log level', async () => {
            const result = await logs.setLevel(value);
            if (!result.ok) throw new Error(result.error.message);
            return `log level: ${value}`;
          });
        });
      },
    },
    { id: 'mode', label: 'Cycle controller mode', shortcuts: ['m'], enabled: true, disabledReason: null, run: toggleMode },
    { id: 'refresh', label: 'Refresh all views', shortcuts: ['r'], enabled: true, disabledReason: null, run: () => void refresh() },
    { id: 'help', label: 'Show help', shortcuts: ['?'], enabled: true, disabledReason: null, run: () => setOverlay({ kind: 'help', selected: 0 }) },
    { id: 'commands', label: 'Search commands', shortcuts: ['C-k'], enabled: true, disabledReason: null, run: () => setOverlay({ kind: 'command', query: '', selected: 0 }) },
    {
      id: 'quit',
      label: 'Quit',
      shortcuts: ['q'],
      enabled: true,
      disabledReason: null,
      run: () => {
        if (props.onQuit === undefined) exit();
        else props.onQuit();
      },
    },
  ];

  /**
   * Legacy projection for the pre-redesign overlays. The full `ActionView`
   * (risk, scope, invocation key) is produced by the new registry; the old
   * shell only needs the label and first key until task 5.5 removes it.
   */
  const actionViews = (list: readonly TuiAction[]): readonly LegacyActionView[] =>
    list.map((action) => ({
      id: action.id,
      label: action.label,
      shortcut: action.shortcuts[0] ?? null,
      enabled: action.enabled,
      disabledReason: action.enabled ? null : action.disabledReason,
    }));

  const searchActions = (query: string): readonly TuiAction[] => {
    const needle = query.trim().toLowerCase();
    if (needle === '') return actions;
    return actions.filter(
      (action) =>
        action.label.toLowerCase().includes(needle) || action.id.toLowerCase().includes(needle),
    );
  };

  /**
   * One registry per render (the table closes over current state). Every input
   * — key, palette, button — executes through `registry.invoke`; nothing calls
   * `action.run()` directly any more (task 4.7).
   */
  const scopeOf = (id: string): string => {
    if (id.startsWith('profile-') || id.startsWith('schedule-') || id.startsWith('script-')) {
      return 'profiles';
    }
    if (id.startsWith('node-') || id === 'exit-ip') return 'proxies';
    if (id.startsWith('activity-')) return 'activity';
    if (id.startsWith('connection-')) return 'connections';
    if (id.startsWith('logs-')) return 'logs';
    return 'global';
  };
  const registry = new ActionRegistry(
    actions.map((action) => ({
      id: action.id,
      label: action.label,
      scope: scopeOf(action.id),
      ...(action.shortcuts[0] === undefined ? {} : { shortcut: action.shortcuts[0] }),
      accelerators: action.shortcuts,
      enabled: action.enabled,
      disabledReason: action.disabledReason,
      target: null,
      feedback: 'inline',
      visible: true,
      run: action.run,
    })),
  );

  const invoke = (id: string): void => {
    void registry.invoke(id).then((result) => {
      if (!result.invoked && result.reason !== null) announce(result.reason, 'warning');
    });
  };

  const keyName = (
    input: string,
    key: {
      readonly return?: boolean;
      readonly escape?: boolean;
      readonly ctrl?: boolean;
      readonly tab?: boolean;
    },
  ): string => {
    if (key.return === true) return 'Enter';
    if (key.escape === true) return 'Esc';
    if (key.ctrl === true) return `C-${input}`;
    if (key.tab === true) return 'Tab';
    return input;
  };

  useInput((input, key) => {
    if (overlay !== null) {
      if (overlay.kind === 'input') {
        if (key.escape) {
          setOverlay(null);
        } else if (key.return) {
          const value = overlay.value.trim();
          setOverlay(null);
          overlay.onSubmit(value);
        } else if (key.backspace || key.delete) {
          setOverlay({ ...overlay, value: overlay.value.slice(0, -1) });
        } else if (input !== '' && !key.ctrl && !key.meta) {
          setOverlay({ ...overlay, value: overlay.value + input });
        }
        return;
      }
      if (overlay.kind === 'help' || overlay.kind === 'detail') {
        const length = overlay.kind === 'help' ? actions.length : overlay.lines.length;
        if (key.escape || input === 'q') {
          setOverlay(null);
        } else if (input === 'j' || key.downArrow) {
          setOverlay({ ...overlay, selected: clampIndex(overlay.selected + 1, length) });
        } else if (input === 'k' || key.upArrow) {
          setOverlay({ ...overlay, selected: clampIndex(overlay.selected - 1, length) });
        } else if (key.return) {
          setOverlay(null);
        }
        return;
      }
      const matches = searchActions(overlay.query);
      if (key.escape) {
        setOverlay(null);
      } else if (key.return) {
        const chosen = matches[overlay.selected];
        setOverlay(null);
        if (chosen !== undefined) invoke(chosen.id);
      } else if (key.upArrow) {
        setOverlay({ ...overlay, selected: clampIndex(overlay.selected - 1, matches.length) });
      } else if (key.downArrow) {
        setOverlay({ ...overlay, selected: clampIndex(overlay.selected + 1, matches.length) });
      } else if (key.backspace || key.delete) {
        setOverlay({ ...overlay, query: overlay.query.slice(0, -1), selected: 0 });
      } else if (input !== '' && !key.ctrl && !key.meta) {
        setOverlay({ ...overlay, query: overlay.query + input, selected: 0 });
      }
      return;
    }

    if (input === 'j' && key.ctrl !== true) {
      moveSelection(1);
      return;
    }
    if (input === 'k' && key.ctrl !== true) {
      moveSelection(-1);
      return;
    }
    const name = keyName(input, key);
    if (name === '') return;
    // The registry owns the key table: one owner per scope, and a disabled
    // action still answers with its reason instead of doing nothing.
    const owner = registry.acceleratorOwner(name, view);
    if (owner !== null) invoke(owner.id);
  });

  const shell = new ShellState({
    columns: size.columns,
    rows: size.rows,
    view,
    footerRows: SHELL_FOOTER_ROWS,
  });
  const problem = snapshot.error?.message ?? auxError;
  const bodyRows = shell.layout.contentRows;
  const overlayRows = Math.max(3, bodyRows - 6);

  let body: React.ReactElement;
  if (overlay?.kind === 'help') {
    body = React.createElement(HelpOverlay, {
      actions: actionViews(actions),
      selected: overlay.selected,
      height: overlayRows,
    });
  } else if (overlay?.kind === 'input') {
    body = React.createElement(InputPage, {
      title: overlay.title,
      prompt: overlay.prompt,
      value: overlay.value,
    });
  } else if (overlay?.kind === 'command') {
    const matches = searchActions(overlay.query);
    body = React.createElement(CommandPalette, {
      query: overlay.query,
      selected: overlay.selected,
      matches: actionViews(matches),
      height: overlayRows,
    });
  } else if (overlay?.kind === 'detail') {
    body = React.createElement(InfoPage, {
      title: overlay.title,
      lines: overlay.lines,
      selected: overlay.selected,
      height: overlayRows,
    });
  } else if (view === 'overview') {
    body = React.createElement(OverviewPage, {
      activeName: snapshot.profiles.find((item) => item.profileId === status.active)?.name ?? null,
      mode,
      revision: status.revision,
      pending: status.pending,
      problem,
      tun: runtimeTun,
      mixedPort: runtimeMixedPort,
      exitIp: exitRecord?.value ?? null,
      exitCheckedAt: exitRecord?.checkedAt ?? null,
      exitStale: exitIpStale(exitRecord, activeGeneration, status.revision),
    });
  } else if (view === 'activity') {
    body =
      operationRows.length === 0
        ? React.createElement(InfoPage, {
            title: 'Activity',
            lines: [
              'no operations accepted since the current manager snapshot',
              'profile refresh and apply actions will appear here',
              'q quits; Esc closes a detail',
            ],
          })
        : React.createElement(ActivityPage, {
            items: operationRows,
            selected,
            detailOpen: activityDetail,
            offline: snapshot.error !== null,
          });
  } else if (view === 'proxies') {
    body = React.createElement(NodesPage, {
      group: `${nodes.group === '' ? 'no group' : nodes.group}${nodeFilter === '' ? '' : ` · filter: ${nodeFilter}`}`,
      rows: visibleProxyRows,
      focusedKey: selectedProxy?.key ?? null,
      stale: nodes.isStale(activeGeneration),
      current:
        typeof nodes.groups[nodes.group]?.['now'] === 'string'
          ? (nodes.groups[nodes.group]?.['now'] as string)
          : null,
    });
  } else if (view === 'connections') {
    body = React.createElement(ConnectionsPage, {
      rows: connectionRows,
      selected,
      offline: snapshot.error !== null,
    });
  } else if (view === 'logs') {
    body = React.createElement(LogsPage, {
      rows: logRows,
      selected,
      filter: logFilter,
      offline: snapshot.error !== null,
      problem: logsProblem,
    });
  } else if (view === 'system') {
    body = React.createElement(DoctorPage, {
      checks: doctorChecks,
      problem,
    });
  } else {
    body = snapshot.error === null
      ? React.createElement(ProfilesPage, {
          profiles,
          selected,
          draft: config.scheduleDraft,
          activeId: status.active,
        })
      : React.createElement(InfoPage, {
          title: 'Profiles',
          lines: [`daemon offline: ${snapshot.error.message}`],
        });
  }

  const elapsed = Math.max(0, Math.floor(elapsedMs / 1000));
  const width = Math.max(20, size.columns - 2);
  const footer = React.createElement(
    React.Fragment,
    null,
    task !== null
      ? React.createElement(
          Text,
          { color: 'yellow' },
          truncateDisplay(`working… ${task.label} · ${String(elapsed)}s`, width),
        )
      : notice !== null
        ? React.createElement(
            Text,
            TONE_COLOR[notice.tone] === null ? {} : { color: TONE_COLOR[notice.tone] as 'green' | 'yellow' | 'red' },
            truncateDisplay(notice.text, width),
          )
        : React.createElement(Text, null, ' '),
    React.createElement(ActionBar, {
      width,
      actions: [
        { id: 'refresh', label: 'Refresh', shortcut: 'r', enabled: true, disabledReason: null },
        { id: 'help', label: 'Help', shortcut: '?', enabled: true, disabledReason: null },
        { id: 'commands', label: 'Commands', shortcut: 'C-k', enabled: true, disabledReason: null },
        { id: 'quit', label: 'Quit', shortcut: 'q', enabled: true, disabledReason: null },
      ],
    }),
    React.createElement(Text, { dimColor: true }, truncateDisplay(SHORTCUT_HINT, width)),
  );

  return React.createElement(
    AdaptiveShell,
    {
      state: shell,
      title: 'clashtui',
      status:
        snapshot.error !== null
          ? `offline: ${snapshot.error.message}`
          : auxError !== null
            ? `partial: ${auxError}`
            : snapshot.loadedAt,
      footer,
    },
    body,
  );
}

export async function runV2Tui(options: V2TuiOptions): Promise<number> {
  const paths = instancePaths(options.instanceRoot);
  const instance = readInstance(paths.instanceFile);
  if (instance === undefined) return 2;
  const runtime = resolveRuntimeDir({
    root: options.instanceRoot,
    instanceId: instance.instanceId,
    env: options.env,
  });
  const token = readFileSync(controlTokenPath(runtime.dir), 'utf8').trim();
  const client = new IpcClient({
    socketPath: controlSocketPath(runtime.dir),
    token,
  });
  const instanceUi = render(React.createElement(V2App, { client }), {
    exitOnCtrlC: true,
  });
  await instanceUi.waitUntilExit();
  return 0;
}
