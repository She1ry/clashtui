/**
 * Production shell (task 5.1).
 *
 * This is the entry point the TUI runs: `AppFrame` + `FocusController` +
 * `ActionRegistry` + the redesigned screens. The previous shell
 * (`v2/run.ts` → `V2App`) stays exported as the migration reference with its
 * regression tests, but nothing here imports its global task/notice, its giant
 * shortcut-hint string or the retired key branches.
 *
 * Migration state (documented in `docs/UI-CONVENTIONS.md`): Overview, Proxies
 * and Profiles use the redesigned screens; Connections, Logs, Activity and
 * System keep their existing bounded components inside the new frame until
 * task 6.x replaces them. Every request goes through the IPC client.
 */

import * as React from 'react';
import { Box, useApp, useInput, useStdout } from 'ink';

import { readFileSync } from 'node:fs';

import type { IpcClient } from '../../ipc/client.js';
import { frameLayout, type FrameLayout } from '../layout.js';
import { FocusController } from '../focus.js';
import {
  ActionRegistry,
  ActionRuntimeMap,
  type ActionFeedback,
  type ActionRisk,
  type ActionView,
} from '../v2/actions.js';
import { copyToTerminal, detailsModel, type CopyOutcome } from '../clipboard.js';
import { resolveTokens, type TuiTokens } from '../design/tokens.js';
import type { TuiTheme } from '../theme.js';
import { decideRisk } from '../design/risk.js';
import {
  ButtonGroup,
  CommandPalette as Palette,
  ConfirmDialog,
  DetailsDialog,
  GlobalBanner,
  InlineFeedback,
  TextField,
  type ActionItem,
} from '../design/controls.js';
import {
  Line,
  NavigationRail,
  NavigationSelector,
  StatusStrip,
  TopNavigation,
} from '../design/primitives.js';
import { PageScreen, type ScreenProps } from '../design/pages/shared.js';
import { OverviewScreen } from '../design/pages/overview.js';
import { ProxiesScreen } from '../design/pages/proxies.js';
import { ProfilesScreen } from '../design/pages/profiles.js';
import { ConnectionsScreen } from '../design/pages/connections.js';
import { LogsScreen } from '../design/pages/logs.js';
import { ActivityScreen, isCancellable } from '../design/pages/activity.js';
import { SystemScreen } from '../design/pages/system.js';
import {
  ActivityWorkflow,
  ConnectionsWorkflow,
  LogsWorkflow,
  NodeWorkflow,
  type ConnectionRow,
  type LatencyRow,
  type LogRow,
  type OperationView,
} from '../v2/workflows.js';
import {
  classifyOutcome,
  exitIpStale,
  exitIpFailure,
  exitRecordFrom,
  formatExitIp,
  outcomeFeedback,
  type ExitIpRecord,
} from '../v2/view-state.js';
import {
  activityModel,
  connectionsModel,
  connectionsRows,
  doctorChecks,
  logsModel,
  operationRows,
  overviewModel,
  planView,
  profileDetailView,
  profilesModel,
  proxiesModel,
  overrideAssets,
  overrideBinding,
  conventionalScriptStatus,
  conventionalScriptApplyStatus,
  overrideFollow,
  overridePreviewText,
  readStatus,
  systemModel,
  type PlanView,
  type ProfileDetailView,
  type StatusRead,
} from './models.js';
import { exitCheckPath, exitFreshSupport, type ExitFreshSupport } from '../exit-check.js';
import { DailyOverviewScreen } from '../design/daily/overview.js';
import { DailyProxiesScreen } from '../design/daily/proxies.js';
import { DailyProfilesScreen } from '../design/daily/profiles.js';
import { DailyConnectionsScreen } from '../design/daily/connections.js';
import { DailyLogsScreen, type DailyLogRow } from '../design/daily/logs.js';
import { DailyActivityScreen } from '../design/daily/activity.js';
import { DailySystemScreen } from '../design/daily/system.js';
import { dailyNavigation } from '../design/daily/navigation.js';
import { fitDailyActions } from '../design/daily/frame.js';
import { L } from '../design/daily/labels.js';
import { DailyScreen } from '../design/daily/frame.js';
import { TokenProvider } from '../design/tokens.js';
import {
  dailyActivityView,
  dailyConnectionsView,
  dailyLogsView,
  dailySystemView,
  dailyOverviewView,
  dailyProfilesView,
  dailyProxiesView,
  proxiesGroups,
  toDailyActions,
} from './daily-view.js';
import { actionsForPage, actionSpec } from './actions.js';
import { PAGE_BY_NUMBER, PAGE_TABLE, navigationItems, type PageId } from './pages.js';
import { ProxiesVisitController, type RoundIdentity, type RoundState } from './visits.js';

const h = React.createElement;

type Method = 'GET' | 'POST' | 'DELETE';

/**
 * Remove a submitted URL, and any userinfo inside it, from operator-facing
 * text: a daemon error may echo the input, and feedback is plain text that
 * ends up in scrollback and screenshots.
 */
function redactUrl(text: string, url: string): string {
  let out = text.split(url).join('<url>');
  try {
    const parsed = new URL(url);
    const userinfo = url.slice(url.indexOf('//') + 2, url.indexOf('@', url.indexOf('//')));
    if (parsed.password !== '' || parsed.username !== '') {
      if (userinfo !== '') out = out.split(userinfo).join('<credentials>');
      if (parsed.username !== '') out = out.split(parsed.username).join('<credentials>');
      if (parsed.password !== '') out = out.split(parsed.password).join('<credentials>');
    }
  } catch {
    // The URL did not parse; the literal replacement above still applies.
  }
  return out;
}

/** The overview's local observation cadence; one read in flight at a time. */
const OVERVIEW_SAMPLE_MS = 5_000;

/** The connections page refresh: sixty seconds, plus an explicit `r`. */
const CONNECTIONS_REFRESH_MS = 60_000;

/** The logs follow cadence; pausing stops it. */
const LOGS_FOLLOW_MS = 5_000;

/** The focusable overflow control on the daily action bar. */
const MORE_ACTION_ID = '__more';

interface Feedback {
  readonly tone: 'success' | 'warning' | 'danger' | 'muted';
  readonly text: string;
}

type Overlay =
  | { readonly kind: 'help'; readonly cursor: number }
  | { readonly kind: 'search'; readonly query: string; readonly cursor: number }
  | {
      readonly kind: 'confirm';
      readonly title: string;
      readonly question: string;
      readonly impacts: readonly string[];
      readonly confirmLabel: string;
      readonly confirmFocused: boolean;
      readonly run: () => void | Promise<void>;
    }
  | {
      readonly kind: 'details';
      readonly title: string;
      readonly text: string;
      readonly sensitive: boolean;
      readonly offset: number;
      readonly copied: CopyOutcome | null;
    }
  | {
      readonly kind: 'input';
      readonly title: string;
      readonly hint: string;
      readonly value: string;
      readonly onSubmit: (value: string) => void;
    }
  | {
      readonly kind: 'form';
      readonly title: string;
      readonly fields: readonly {
        readonly label: string;
        readonly value: string;
        readonly hint: string;
      }[];
      readonly cursor: number;
      /** Shown in one line; never contains a submitted URL. */
      readonly error: string | null;
      readonly busy: boolean;
      readonly onSubmit: (values: readonly string[]) => void;
    };

interface Draft {
  readonly profileId: string;
  readonly value: string;
  readonly saved: boolean;
  readonly valid: boolean;
  readonly message: string | null;
}

export interface ProductionAppProps {
  readonly client: IpcClient;
  readonly columns?: number;
  readonly rows?: number;
  readonly onQuit?: () => void;
  /**
   * Overview observation cadence. Production uses five seconds; a test that
   * exercises the loop's semantics can shorten it instead of sleeping.
   */
  readonly sampleIntervalMs?: number;
  /** Connections refresh cadence; production uses one minute. */
  readonly connectionsIntervalMs?: number;
  /** Logs follow cadence; production uses five seconds. */
  readonly logsIntervalMs?: number;
  readonly tokens?: TuiTokens;
  /** Optional legacy theme; the app never loads files itself. */
  readonly theme?: TuiTheme;
  readonly capabilities?: readonly string[];
  readonly now?: () => Date;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Typed helper so the frame props are contextually checked, not guessed. */
function shellNode(props: ScreenProps, content: React.ReactNode): React.ReactElement {
  return React.createElement(PageScreen, props, content);
}

export function ProductionApp(props: ProductionAppProps): React.ReactElement {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const now = props.now ?? (() => new Date());
  const tokens = React.useMemo(
    () =>
      props.tokens ??
      resolveTokens({
        theme: props.theme,
        env: process.env,
        isTty: process.stdout.isTTY === true,
        preset: 'daily',
      }),
    [props.theme, props.tokens],
  );
  const client = props.client;
  const capabilities = props.capabilities ?? [];
  const hasActivationPlan = capabilities.includes('profiles.activation-plan.v1') || capabilities.length === 0;
  const nodes = React.useMemo(() => new NodeWorkflow(client), [client]);
  const activity = React.useMemo(() => new ActivityWorkflow(client), [client]);
  const connections = React.useMemo(() => new ConnectionsWorkflow(client), [client]);
  const logs = React.useMemo(() => new LogsWorkflow(client), [client]);
  const focus = React.useMemo(() => new FocusController({ root: 'overview' }), []);
  const runtime = React.useMemo(() => new ActionRuntimeMap(), []);

  const [size, setSize] = React.useState({
    columns: props.columns ?? (stdout as unknown as { columns?: number }).columns ?? 100,
    rows: props.rows ?? (stdout as unknown as { rows?: number }).rows ?? 30,
  });
  React.useEffect(() => {
    if (props.columns !== undefined && props.rows !== undefined) return undefined;
    const target = stdout as unknown as {
      on?: (event: string, listener: () => void) => void;
      off?: (event: string, listener: () => void) => void;
      columns?: number;
      rows?: number;
    };
    const onResize = (): void => {
      setSize({ columns: target.columns ?? 100, rows: target.rows ?? 30 });
    };
    target.on?.('resize', onResize);
    return () => {
      target.off?.('resize', onResize);
    };
  }, [props.columns, props.rows, stdout]);

  const [route, setRoute] = React.useState<PageId>('overview');
  const [status, setStatus] = React.useState<StatusRead>(readStatus(null));
  const [statusLoaded, setStatusLoaded] = React.useState(false);
  const [rawStatus, setRawStatus] = React.useState<unknown>(null);
  const [offline, setOffline] = React.useState<string | null>(null);
  const [mode, setMode] = React.useState<string | null>(null);
  const [connectionCount, setConnectionCount] = React.useState<number | null>(null);
  const [plan, setPlan] = React.useState<PlanView | null>(null);
  const [detail, setDetail] = React.useState<ProfileDetailView | null>(null);
  const [selectedProfile, setSelectedProfile] = React.useState<string | null>(null);
  /** True once the operator moved the profile row cursor themselves. */
  const profileChosen = React.useRef(false);
  const [detailOpen, setDetailOpen] = React.useState(false);
  const [exitRecord, setExitRecord] = React.useState<ExitIpRecord | null>(null);
  /**
   * The startup exit check: idle → checking → done/failed/unsupported, latched so
   * a re-render, a page switch or a resize can never start another one.
   */
  const [startupExit, setStartupExit] = React.useState<{
    readonly status: 'idle' | 'checking' | 'done' | 'failed' | 'unsupported';
    readonly reason: string | null;
  }>({ status: 'idle', reason: null });
  const startupExitStarted = React.useRef(false);
  const [nodeGroups, setNodeGroups] = React.useState<readonly string[]>([]);
  const [nodeRows, setNodeRows] = React.useState<readonly LatencyRow[]>([]);
  const [nodeFilter, setNodeFilter] = React.useState('');
  const [nodeSort, setNodeSort] = React.useState<'name' | 'latency'>('name');
  const [operations, setOperations] = React.useState<readonly OperationView[]>([]);
  const [connectionRows, setConnectionRows] = React.useState<readonly ConnectionRow[]>([]);
  const [logRows, setLogRows] = React.useState<readonly LogRow[]>([]);
  /** The rows as the scroll/pause callbacks see them. */
  const logRowsRef = React.useRef<readonly LogRow[]>([]);
  logRowsRef.current = logRows;
  const [logFilter, setLogFilter] = React.useState('');
  const [logTotal, setLogTotal] = React.useState(0);
  const [logsPaused, setLogsPaused] = React.useState(false);
  const [logsOffset, setLogsOffset] = React.useState(0);
  /** `c` hides the local view; it never deletes the daemon's history. */
  const [logsViewCleared, setLogsViewCleared] = React.useState(false);
  /**
   * The oldest line on screen when the follow was paused. A reload while paused
   * re-finds it, so new lines never push the window out from under the reader.
   */
  const logAnchor = React.useRef<DailyLogRow | null>(null);
  /** The pause flag as the async loader sees it. */
  const logsPausedRef = React.useRef(false);
  logsPausedRef.current = logsPaused;
  const [logsLoadedAt, setLogsLoadedAt] = React.useState<string | null>(null);
  const [logsError, setLogsError] = React.useState<string | null>(null);
  const [logsStreamError, setLogsStreamError] = React.useState<string | null>(null);
  const [connectionFilter, setConnectionFilter] = React.useState('');
  const [connectionDetailOpen, setConnectionDetailOpen] = React.useState(false);
  /** The cursor as the async loaders see it, without stale closures. */
  const contentCursorRef = React.useRef<string | null>(null);
  /**
   * Move the content cursor and keep the ref in step *synchronously*: the
   * async loaders compare against it, and an effect would leave one commit in
   * which a just-moved cursor still looks like the previous row.
   */
  const updateCursor = React.useCallback(
    (next: string | null | ((current: string | null) => string | null)): void => {
      setContentCursor((current) => {
        const value = typeof next === 'function' ? next(current) : next;
        contentCursorRef.current = value;
        return value;
      });
    },
    [],
  );
  /** The clock, read through a ref so loaders stay referentially stable. */
  const nowRef = React.useRef(now);
  nowRef.current = now;
  const [connectionsLoading, setConnectionsLoading] = React.useState(false);
  const [connectionsLoadedAt, setConnectionsLoadedAt] = React.useState<string | null>(null);
  const [connectionsError, setConnectionsError] = React.useState<string | null>(null);
  const [activityFilter, setActivityFilter] = React.useState<'all' | 'active' | 'failed' | 'succeeded'>('all');
  const [activityDetailOpen, setActivityDetailOpen] = React.useState(false);
  const [activityLoadedAt, setActivityLoadedAt] = React.useState<string | null>(null);
  const [activityError, setActivityError] = React.useState<string | null>(null);
  const [activityOffset, setActivityOffset] = React.useState(0);
  /** Cursors of the pages behind the current one; `null` is the newest page. */
  const [activityStack, setActivityStack] = React.useState<readonly (string | null)[]>([]);
  const [activityNextCursor, setActivityNextCursor] = React.useState<string | null>(null);
  const [activityTotal, setActivityTotal] = React.useState<number | null>(null);
  const [activityLoading, setActivityLoading] = React.useState(false);
  const [doctor, setDoctor] = React.useState<ReturnType<typeof doctorChecks>>([]);
  const [systemProblem, setSystemProblem] = React.useState<string | null>(null);
  const [systemLoading, setSystemLoading] = React.useState(false);
  const [systemLoadedAt, setSystemLoadedAt] = React.useState<string | null>(null);
  const [modeDraft, setModeDraft] = React.useState<'rule' | 'global' | 'direct'>('rule');
  const [modeSaved, setModeSaved] = React.useState(true);
  const [linkedOperationId, setLinkedOperationId] = React.useState<string | null>(null);
  const [overrideAssetList, setOverrideAssetList] = React.useState<ReturnType<typeof overrideAssets>>([]);
  const [overrideBound, setOverrideBound] = React.useState<ReturnType<typeof overrideBinding>>({ kind: 'none', assetId: null });
  const [overrideConventionalScript, setOverrideConventionalScript] = React.useState<ReturnType<typeof conventionalScriptStatus>>(null);
  const [overrideScriptApplyStatus, setOverrideScriptApplyStatus] = React.useState<ReturnType<typeof conventionalScriptApplyStatus>>(null);
  const [overrideFollowStatus, setOverrideFollowStatus] = React.useState<ReturnType<typeof overrideFollow> | null>(null);
  const focusMemory = React.useRef<Record<string, string | null>>({});
  const [draft, setDraft] = React.useState<Draft | null>(null);
  const [overlay, setOverlay] = React.useState<Overlay | null>(null);
  const [feedback, setFeedback] = React.useState<Feedback | null>(null);
  const [round, setRound] = React.useState<RoundState>({ kind: 'idle' });
  const [navCursor, setNavCursor] = React.useState<PageId>('overview');
  const [actionCursor, setActionCursor] = React.useState<string | null>(null);
  /**
   * The focusable `更多` menu. `null` = closed; otherwise the id of the action
   * the menu cursor sits on. The menu is a modal scope, so no key reaches the
   * page underneath.
   */
  const [moreMenu, setMoreMenu] = React.useState<{ readonly cursor: string | null } | null>(null);
  /** One overview status read at a time; a slow sample must not stack up. */
  const sampling = React.useRef(false);
  /** The same guard for the connections refresh. */
  const samplingConnections = React.useRef(false);
  /** One connections read at a time; a slow daemon must not stack them. */
  const connectionsRead = React.useRef<Promise<
    Awaited<ReturnType<typeof connections.load>>
  > | null>(null);
  const [contentCursor, setContentCursor] = React.useState<string | null>(null);
  const [, setFrame] = React.useState(0);
  const repaint = React.useCallback(() => setFrame((value) => value + 1), []);

  const openOverlay = React.useCallback(
    (next: Overlay): void => {
      setOverlay(next);
      // A modal scope is pushed once; editing its text must not stack scopes.
      if (overlay === null) {
        focus.openModal(next.kind, {
          targetId: next.kind,
          textInput: next.kind === 'input' || next.kind === 'search',
        });
      }
    },
    [focus, overlay],
  );
  const closeOverlay = React.useCallback((): void => {
    setOverlay(null);
    focus.closeModal();
  }, [focus]);

  const safety = size.columns < 60 || size.rows < 18;
  const statusRef = React.useRef(status);
  statusRef.current = status;
  React.useEffect(() => {
    focusMemory.current[route] = contentCursor;
  }, [contentCursor, route]);
  const goTo = React.useCallback(
    (page: PageId): void => {
      focusMemory.current[route] = contentCursor;
      setRoute(page);
      setNavCursor(page);
      updateCursor(focusMemory.current[page] ?? null);
      // Opening a page lands on its content, so j/k scrolls the page, not the rail.
      focus.focus('content', null);
    },
    [contentCursor, focus, route],
  );

  const request = React.useCallback(
    <T,>(method: Method, path: string, body?: unknown): Promise<T> =>
      client.request<T>(method, path, body as never),
    [client],
  );

  // ------------------------------------------------------- startup exit check

  /**
   * One forced exit check per TUI launch.
   *
   * The plan asks for a measurement, not for a cached answer: the capability is
   * required (an unadvertised one is `unsupported`, never assumed), the request
   * asks for `fresh=1`, and the profile/generation it was started for is
   * captured now. A result that arrives after a profile switch therefore keeps
   * its old identity and `exitIpStale` marks it — it can never be presented as
   * the new profile's exit. Nothing here selects a node, and the interface draws
   * before the answer arrives: the call is fired from an effect, not awaited.
   */
  React.useEffect(() => {
    if (startupExitStarted.current) return;
    startupExitStarted.current = true;
    // `capabilities` empty means the caller did not negotiate; that is not
    // evidence of support (see docs/PITFALLS.md on optional probes).
    const support: ExitFreshSupport = exitFreshSupport(
      capabilities.length === 0 ? null : capabilities,
    );
    if (support === 'unsupported') {
      setStartupExit({
        status: 'unsupported',
        reason: 'daemon did not advertise exit-ip.fresh.v1',
      });
      return;
    }
    setStartupExit({ status: 'checking', reason: null });
    const identity = {
      generationId: statusRef.current.activeGenerationId,
      revision: statusRef.current.revision,
    };
    void (async () => {
      try {
        const value = await request<Record<string, unknown>>('GET', exitCheckPath('fresh'));
        const failure = exitIpFailure(value);
        if (failure !== null) throw new Error(failure);
        setExitRecord({
          ...exitRecordFrom(value),
          checkedAt: now().toISOString(),
          generationId: identity.generationId,
          revision: identity.revision,
        });
        setStartupExit({ status: 'done', reason: null });
      } catch (error) {
        setStartupExit({ status: 'failed', reason: messageOf(error) });
      } finally {
        repaint();
      }
    })();
    // One launch, one check: the latch above owns the guard, and `capabilities`
    // is a fresh array on every render when the caller omits it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ------------------------------------------------------------------ reads

  const statusRead = React.useRef<Promise<StatusRead | null> | null>(null);
  const loadStatus = React.useCallback(async (): Promise<StatusRead | null> => {
    // One status read at a time: the page load, the observation loop and an
    // explicit refresh all want the same snapshot, and three simultaneous
    // reads are three chances to paint an older answer last.
    if (statusRead.current !== null) return statusRead.current;
    const run = (async (): Promise<StatusRead | null> => {
    let fresh: StatusRead | null = null;
    try {
      const snapshot = await client.status();
      setRawStatus(snapshot);
      fresh = readStatus(snapshot);
      setStatus(fresh);
      setStatusLoaded(true);
      setOffline(null);
    } catch (error) {
      setOffline(messageOf(error));
    }
    try {
      const value = await request<{ mode?: string }>('GET', '/v1/app/mode');
      setMode(typeof value.mode === 'string' ? value.mode : null);
    } catch {
      setMode(null);
    }
    try {
      const value = await request<Record<string, unknown>>('GET', '/v1/app/connections');
      setConnectionCount(connectionsRows(value).length);
    } catch {
      setConnectionCount(null);
    }
    return fresh;
    })();
    statusRead.current = run;
    try {
      return await run;
    } finally {
      if (statusRead.current === run) statusRead.current = null;
    }
  }, [client, request]);

  const loadProfiles = React.useCallback(async (): Promise<void> => {
    try {
      const list = await request<readonly { profileId?: string }[]>('GET', '/v1/app/profiles');
      setSelectedProfile((current) => {
        // Once the operator picks a row, that choice survives a reload.
        if (
          profileChosen.current &&
          current !== null &&
          list.some((entry) => entry.profileId === current)
        ) {
          return current;
        }
        // The daemon lists profiles in state order, so the first row is not the
        // profile anyone is looking at. Open on the active one; before the first
        // status read lands there is nothing to prefer.
        const active = statusRef.current.activeProfileId;
        if (active !== null && list.some((entry) => entry.profileId === active)) return active;
        return current !== null && list.some((entry) => entry.profileId === current)
          ? current
          : (list.find((entry) => typeof entry.profileId === 'string')?.profileId ?? null);
      });
    } catch {
      // The status read already surfaces an offline daemon.
    }
  }, [request]);

  const loadedProfile = React.useRef<string | null>(null);
  const loadOverrideStatus = React.useCallback(
    async (profileId: string): Promise<void> => {
      if (loadedProfile.current !== profileId) return;
      try {
        const overridesRaw = await request<Record<string, unknown>>(
          'GET',
          `/v1/app/profiles/${encodeURIComponent(profileId)}/overrides`,
        );
        if (loadedProfile.current !== profileId) return;
        setOverrideAssetList(overrideAssets(overridesRaw));
        setOverrideBound(overrideBinding(overridesRaw));
        setOverrideConventionalScript(conventionalScriptStatus(overridesRaw));
        setOverrideScriptApplyStatus(conventionalScriptApplyStatus(overridesRaw));
        setOverrideFollowStatus(overrideFollow(overridesRaw));
      } catch {
        if (loadedProfile.current !== profileId) return;
        setOverrideAssetList([]);
        setOverrideBound({ kind: 'none', assetId: null });
        setOverrideConventionalScript(null);
        setOverrideScriptApplyStatus(null);
        setOverrideFollowStatus(null);
      }
    },
    [request],
  );
  const loadSelected = React.useCallback(
    async (profileId: string | null = selectedProfile): Promise<void> => {
      if (profileId === null) return;
      loadedProfile.current = profileId;
      try {
        const value = await request<Record<string, unknown>>(
          'GET',
          `/v1/app/profiles/${encodeURIComponent(profileId)}`,
        );
        setDetail(profileDetailView(value));
      } catch (error) {
        setFeedback({ tone: 'danger', text: `profile detail: ${messageOf(error)}` });
      }
      await loadOverrideStatus(profileId);
      if (!hasActivationPlan) {
        // An older daemon cannot describe the impact; the UI must not invent it.
        setPlan(null);
        return;
      }
      try {
        const value = await request<Record<string, unknown>>(
          'GET',
          `/v1/app/profiles/${encodeURIComponent(profileId)}/activation-plan`,
        );
        setPlan(planView(value));
      } catch {
        setPlan(null);
      }
    },
    [loadOverrideStatus, request, selectedProfile],
  );

  const loadNodes = React.useCallback(async (): Promise<void> => {
    const loaded = await nodes.load();
    if (!loaded.ok) {
      setFeedback({ tone: 'danger', text: `proxies: ${loaded.error.message}` });
      return;
    }
    setNodeGroups(loaded.data);
    setNodeRows(nodes.targets().map((target) => ({
      key: target.key,
      name: target.name,
      delayMs: null,
      status: 'untested' as const,
    })));
  }, [nodes]);

  /**
   * One logs read. The page claims `following`, so the same read is also what the
   * follow timer calls; before this the page was a single snapshot taken on entry
   * and every later line needed a manual refresh.
   */
  /**
   * Pause (or resume) the follow and set the window in the same step.
   *
   * `offset` is counted from the tail; the anchor is the oldest visible line, so
   * a reload can put the window back on it. Resuming clears both and returns to
   * the tail.
   */
  const setLogViewport = React.useCallback(
    (paused: boolean, offset: number): void => {
      setLogsPaused(paused);
      const rows = logRowsRef.current;
      const clamped = Math.max(0, Math.min(Math.max(0, rows.length - 1), offset));
      setLogsOffset(paused ? clamped : 0);
      logAnchor.current = paused ? (rows[rows.length - 1 - clamped] ?? null) : null;
    },
    [],
  );

  const reloadLogs = React.useCallback(async (): Promise<void> => {
    const result = await logs.load(logFilter);
    if (!result.ok) {
      setLogsError(result.error.message);
      return;
    }
    const rows = result.data;
    setLogRows(rows);
    setLogTotal(rows.length);
    setLogsLoadedAt(nowRef.current().toISOString());
    setLogsError(null);
    setLogsStreamError(logs.streamError);
    setLogsViewCleared(false);
    // A paused window stays on the lines the reader was looking at. The anchor
    // is the oldest of them; when the buffer rotated it out, keep the same
    // distance from the tail instead of jumping to the end.
    if (logsPausedRef.current) {
      const anchor = logAnchor.current;
      const index =
        anchor === null
          ? -1
          : rows.findIndex(
              (row) =>
                row.time === anchor.time &&
                row.type === anchor.type &&
                row.payload === anchor.payload,
            );
      if (index >= 0) {
        setLogsOffset(Math.max(0, rows.length - 1 - index));
      } else {
        setLogsOffset((offset) => Math.max(0, Math.min(Math.max(0, rows.length - 1), offset)));
      }
    }
  }, [logFilter, logs]);

  /**
   * Store a connections snapshot and settle the cursor.
   *
   * The list draws a marker from the model's fallback, so a `null` cursor while
   * rows exist makes the screen point at a row that `x` refuses to close. The
   * cursor therefore follows the visible row; when the row it was on vanished,
   * that is said once, and nothing is closed.
   */
  /**
   * Read one page of the retained operation history.
   *
   * The daemon pages by cursor and reports `total` and `nextCursor`; the app
   * keeps a stack of visited cursors so "newer" is possible, and nothing here
   * claims the first page is everything.
   */
  const loadActivityPage = React.useCallback(
    async (cursor: string | null): Promise<void> => {
      setActivityLoading(true);
      try {
        const reply = await request<{
          operations?: unknown;
          nextCursor?: string | null;
          total?: number;
        }>(
          'GET',
          `/v1/operations?limit=100${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`,
        );
        const rows = operationRows(reply)
          .map((row) => ({
            ...row,
            // The activity page reads the structured error; `failure` is the
            // flat summary the legacy rows carried.
            failure: row.error === null ? null : `${row.error.message} (${row.error.code})`,
          }))
          // Newest first, in the data and not only on screen: the cursor, the
          // detail pane and the pager all read this array.
          .sort((left, right) => {
            const at = Date.parse(right.acceptedAt) - Date.parse(left.acceptedAt);
            return Number.isFinite(at) ? at : 0;
          });
        setOperations(rows);
        updateCursor((current) =>
          current !== null && rows.some((row) => row.operationId === current)
            ? current
            : (rows[0]?.operationId ?? null),
        );
        setActivityLoadedAt(nowRef.current().toISOString());
        setActivityError(null);
        setActivityNextCursor(
          typeof reply.nextCursor === 'string' && reply.nextCursor !== ''
            ? reply.nextCursor
            : null,
        );
        setActivityTotal(typeof reply.total === 'number' ? reply.total : null);
        const running = rows.find((row) => row.state === 'running' || row.state === 'queued');
        setLinkedOperationId(running?.operationId ?? null);
      } catch (error) {
        setActivityError(messageOf(error));
      } finally {
        setActivityLoading(false);
      }
    },
    [request, updateCursor],
  );

  const applyConnections = React.useCallback(
    (result: Awaited<ReturnType<typeof connections.load>>): void => {
      if (!result.ok) {
        setConnectionsError(result.error.message);
        return;
      }
      const rows = result.data;
      const current = contentCursorRef.current;
      const vanished = current !== null && !rows.some((row) => row.id === current);
      setConnectionRows(rows);
      setConnectionsLoadedAt(nowRef.current().toISOString());
      setConnectionsError(null);
      if (vanished) {
        setFeedback({ tone: 'muted', text: '所选连接已关闭或消失' });
      }
      updateCursor((cursor) => {
        if (cursor !== null && rows.some((row) => row.id === cursor)) return cursor;
        return rows[0]?.id ?? null;
      });
    },
    [],
  );

  const readConnections = React.useCallback(
    async (): Promise<Awaited<ReturnType<typeof connections.load>>> => {
      if (connectionsRead.current !== null) return connectionsRead.current;
      const run = connections.load();
      connectionsRead.current = run;
      try {
        return await run;
      } finally {
        if (connectionsRead.current === run) connectionsRead.current = null;
      }
    },
    [connections],
  );

  const loadPage = React.useCallback(
    async (page: PageId): Promise<void> => {
      if (page === 'system') {
        const fresh = await loadStatus();
        const active = fresh?.activeProfileId ?? statusRef.current.activeProfileId;
        if (active !== null) await loadSelected(active);
        const currentMode = fresh === null ? mode : mode;
        if (currentMode === 'rule' || currentMode === 'global' || currentMode === 'direct') {
          setModeDraft(currentMode);
          setModeSaved(true);
        }
      }
      if (page === 'overview') {
        const fresh = await loadStatus();
        const active = fresh?.activeProfileId ?? statusRef.current.activeProfileId;
        if (active !== null) await loadSelected(active);
        // The current group/node come from the local catalog read; no probe and
        // no public request is triggered by opening the page.
        await loadNodes();
      }
      if (page === 'proxies') {
        // The node catalogue and the latency freshness both compare against the
        // active generation, so the status read is part of loading this page.
        await loadStatus();
        await loadNodes();
      }
      if (page === 'profiles') {
        // Status first: the row marker and the `active:` strip come from the
        // daemon's active profile, so a switch is invisible without this read.
        await loadStatus();
        await loadProfiles();
        await loadSelected();
      }
      if (page === 'activity') {
        setActivityStack([]);
        await loadActivityPage(null);
      }
      if (page === 'connections') {
        setConnectionsLoading(true);
        const result = await readConnections();
        setConnectionsLoading(false);
        applyConnections(result);
      }
      if (page === 'logs') {
        await reloadLogs();
      }
      if (page === 'system') {
        setSystemLoading(true);
        try {
          const report = await request<Record<string, unknown>>('GET', '/v1/app/doctor');
          setDoctor(doctorChecks(report));
          setSystemProblem(null);
          setSystemLoadedAt(now().toISOString());
        } catch (error) {
          setSystemProblem(messageOf(error));
        } finally {
          setSystemLoading(false);
        }
      }
    },
    [
      activity,
      applyConnections,
      loadActivityPage,
      loadNodes,
      loadProfiles,
      loadSelected,
      loadStatus,
      readConnections,
      reloadLogs,
    ],
  );

  // Selecting another profile in the list must load its own detail, plan and
  // override binding; otherwise the panels keep describing the previous one.
  React.useEffect(() => {
    if (route !== 'profiles' || selectedProfile === null) return;
    if (loadedProfile.current === selectedProfile) return;
    void loadSelected(selectedProfile);
  }, [loadSelected, route, selectedProfile]);

  React.useEffect(() => {
    if (route !== 'profiles' || selectedProfile === null) return undefined;
    let live = true;
    let inFlight = false;
    const refresh = async (): Promise<void> => {
      if (!live || inFlight || loadedProfile.current !== selectedProfile) return;
      inFlight = true;
      try {
        await loadOverrideStatus(selectedProfile);
      } finally {
        inFlight = false;
      }
    };
    const timer = setInterval(() => void refresh(), 3_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [loadOverrideStatus, route, selectedProfile]);

  const loadedRoute = React.useRef<PageId | null>(null);
  React.useEffect(() => {
    void loadStatus();
    void loadProfiles();
  }, [loadProfiles, loadStatus]);
  React.useEffect(() => {
    if (loadedRoute.current === route) return;
    loadedRoute.current = route;
    void loadPage(route);
  }, [loadPage, route]);

  // ------------------------------------------------------------ page visits

  const visit = React.useMemo(
    () =>
      new ProxiesVisitController({
        request: (method: string, path: string, body?: unknown) =>
          request(method as Method, path, body),
        now,
        targets: () => nodes.targets().map((target) => ({ key: target.key, name: target.name })),
        applyResults: (measurements, identity) => {
          // The page may have moved on; a round for another group must not
          // rewrite the list that is on screen.
          if (identity.group !== nodes.group) return;
          nodes.results.clear();
          for (const measurement of measurements) {
            nodes.results.set(measurement.key, {
              key: measurement.key,
              name: measurement.name,
              delayMs: measurement.delayMs,
              status: measurement.status,
            });
          }
          nodes.testedGeneration = identity.generationId;
          nodes.testedProfileId = identity.profileId;
          setNodeRows(
            nodes.targets().map((target) =>
              nodes.results.get(target.key) ?? {
                key: target.key,
                name: target.name,
                delayMs: null,
                status: 'untested' as const,
              },
            ),
          );
          repaint();
        },
        onChange: (state) => {
          setRound(state);
          repaint();
        },
      }),
    [nodes, now, repaint, request],
  );

  const identityOf = React.useCallback(
    (group: string): RoundIdentity => ({
      profileId: status.activeProfileId,
      generationId: status.activeGenerationId,
      group,
    }),
    [status.activeGenerationId, status.activeProfileId],
  );

  const entered = React.useRef(false);
  React.useEffect(() => {
    if (route !== 'proxies') {
      if (entered.current) {
        entered.current = false;
        visit.leave();
      }
      return undefined;
    }
    if (!entered.current) {
      entered.current = true;
      visit.enter();
    }
    const timer = setInterval(() => {
      void visit.poll();
    }, 1000);
    return () => {
      clearInterval(timer);
    };
    // A visit starts on entry; re-renders, scrolling and group changes do not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route]);

  /**
   * A local observation of the traffic snapshot while the overview is open.
   *
   * Five seconds, one read in flight at a time, and nothing else: the sample is
   * the daemon's own `/v1/status`, so the counters keep their `sampledAt` and an
   * old value is labelled old instead of being repainted as current. The
   * public exit check is *not* part of this cadence — it runs once per launch.
   */
  React.useEffect(() => {
    if (route !== 'overview') return undefined;
    let live = true;
    const sample = async (): Promise<void> => {
      if (sampling.current) return;
      sampling.current = true;
      try {
        await loadStatus();
      } finally {
        sampling.current = false;
      }
      if (!live) return;
    };
    void sample();
    const timer = setInterval(() => {
      void sample();
    }, props.sampleIntervalMs ?? OVERVIEW_SAMPLE_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [loadStatus, props.sampleIntervalMs, route]);

  /**
   * The connections page refreshes itself once a minute while it is open, and
   * `r` refreshes it on demand. The read is serialised, the last snapshot stays
   * on screen when a read fails (the model marks it stale), and a refresh that
   * drops the selected connection says so instead of retargeting the next `x`.
   */
  React.useEffect(() => {
    if (route !== 'connections') return undefined;
    let live = true;
    const refresh = async (): Promise<void> => {
      if (samplingConnections.current) return;
      samplingConnections.current = true;
      try {
        const result = await readConnections();
        if (!live) return;
        applyConnections(result);
      } finally {
        samplingConnections.current = false;
      }
    };
    const timer = setInterval(() => {
      void refresh();
    }, props.connectionsIntervalMs ?? CONNECTIONS_REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [applyConnections, props.connectionsIntervalMs, readConnections, route]);

  // `following` means following: read the daemon's log buffer every five
  // seconds while the page is open and not paused. Leaving the page or pausing
  // stops the read; nothing here touches the network or the core.
  React.useEffect(() => {
    if (route !== 'logs' || logsPaused) return undefined;
    let live = true;
    const read = async (): Promise<void> => {
      if (!live) return;
      await reloadLogs();
    };
    const timer = setInterval(() => {
      void read();
    }, props.logsIntervalMs ?? LOGS_FOLLOW_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [logsPaused, props.logsIntervalMs, reloadLogs, route]);

  // Start the one probe for this visit as soon as the catalog and group exist.
  // `begin` is idempotent per visit, so later re-renders are no-ops.
  React.useEffect(() => {
    if (route !== 'proxies') return;
    if (nodes.group === '') return;
    void visit.begin(identityOf(nodes.group));
  }, [identityOf, nodeGroups, nodes.group, route, visit]);

  // ------------------------------------------------------------- actions

  const invokeAction = React.useCallback(
    async (action: ActionView, task: () => Promise<unknown>, success: string): Promise<void> => {
      const started = runtime.start({ action, at: now().toISOString() });
      if (started.joined) {
        setFeedback({ tone: 'warning', text: `${action.label}: already running` });
        return;
      }
      try {
        const result = await task();
        runtime.settle(action.invocationKey, 'succeeded');
        // The verdict decides the wording: reusing the success copy on a failure
        // is how "fail: profile switched" happened.
        setFeedback(outcomeFeedback(classifyOutcome(result), success, action.label));
      } catch (error) {
        runtime.settle(action.invocationKey, 'failed', { error: messageOf(error) });
        setFeedback({ tone: 'danger', text: `${action.label}: ${messageOf(error)}` });
      } finally {
        repaint();
        void loadStatus();
      }
    },
    [loadStatus, now, repaint, runtime],
  );

  const openConfirm = React.useCallback(
    (input: {
      readonly title: string;
      readonly question: string;
      readonly impacts: readonly string[];
      readonly confirmLabel: string;
      readonly run: () => void | Promise<void>;
    }): void => {
      openOverlay({ ...input, kind: 'confirm', confirmFocused: false });
    },
    [],
  );

  const viewOf = React.useCallback(
    (id: string, target: string | null = null): ActionView => {
      const spec = actionSpec(id);
      return {
        id,
        label: spec?.label ?? id,
        shortcut: spec?.accelerator ?? null,
        accelerator: spec?.accelerator ?? null,
        accelerators: spec?.accelerator === null || spec?.accelerator === undefined ? [] : [spec.accelerator],
        scope: route,
        enabled: true,
        disabledReason: null,
        risk: spec?.risk ?? 'immediate',
        target,
        invocationKey: `${id}::${target ?? ''}`,
        feedback: spec?.feedback ?? 'inline',
        visible: true,
      };
    },
    [route],
  );

  const useProfile = React.useCallback(
    async (action: ActionView): Promise<void> => {
      if (selectedProfile === null) return;
      let fresh: PlanView | null;
      try {
        fresh = planView(
          await request<Record<string, unknown>>(
            'GET',
            `/v1/app/profiles/${encodeURIComponent(selectedProfile)}/activation-plan`,
          ),
        );
        setPlan(fresh);
      } catch (error) {
        setFeedback({ tone: 'danger', text: `activation plan: ${messageOf(error)}` });
        return;
      }
      if (fresh === null) {
        setFeedback({
          tone: 'danger',
          text: hasActivationPlan
            ? 'activation plan unavailable; reopen Profiles to retry'
            : 'this daemon cannot describe the impact; update the manager before switching',
        });
        return;
      }
      const decision = decideRisk(
        { label: action.label, risk: 'impact-aware', enabled: true, disabledReason: null },
        {
          activationEffect: fresh.effect,
          impacts: fresh.impacts,
          reasons: fresh.reasons.map((entry) => entry.message),
        },
      );
      const submit = async (): Promise<void> => {
        await invokeAction(
          action,
          () =>
            request('POST', `/v1/app/profiles/${encodeURIComponent(selectedProfile)}/use`, {
              expectedRevision: fresh.expectedRevision,
              targetGenerationId: fresh.targetGenerationId,
              allowRestart: fresh.effect === 'restart' || fresh.effect === 'unknown',
            }),
          'profile switched',
        );
        await loadSelected(selectedProfile);
      };
      if (decision.kind === 'blocked') {
        setFeedback({ tone: 'danger', text: decision.reason });
        return;
      }
      if (decision.kind === 'confirm') {
        openConfirm({
          title: decision.title,
          question: decision.question,
          impacts: decision.impacts,
          confirmLabel: decision.confirmLabel,
          run: submit,
        });
        return;
      }
      await submit();
    },
    [hasActivationPlan, invokeAction, loadSelected, openConfirm, request, selectedProfile],
  );

  const handlers: Readonly<Record<string, () => void | Promise<void>>> = {
    'global.quit': () => {
      if (props.onQuit === undefined) exit();
      else props.onQuit();
    },
    'global.help': () => openOverlay({ kind: 'help', cursor: 0 }),
    'global.commands': () => openOverlay({ kind: 'search', query: '', cursor: 0 }),
    'global.refresh': async () => {
      await loadPage(route);
      setFeedback({ tone: 'success', text: 'refreshed' });
    },
    'overview.open-proxies': () => goTo('proxies'),
    'overview.switch': () => {
      goTo('profiles');
      setDetailOpen(true);
    },
    'overview.check-exit': async () => {
      const action = viewOf('overview.check-exit', null);
      await invokeAction(
        action,
        async () => {
          const value = await request<Record<string, unknown>>('GET', '/v1/app/ip');
          // `200` with every probe failed is not a successful check.
          const failure = exitIpFailure(value);
          if (failure !== null) throw new Error(failure);
          const record = exitRecordFrom(value);
          setExitRecord({
            ...record,
            checkedAt: now().toISOString(),
            generationId: status.activeGenerationId,
            revision: status.revision,
          });
          return value;
        },
        'exit IP checked',
      );
    },
    'overview.refresh': async () => {
      if (status.activeProfileId === null) {
        setFeedback({ tone: 'warning', text: 'no active profile' });
        return;
      }
      await invokeAction(
        viewOf('overview.refresh', status.activeProfileId),
        () =>
          request('POST', `/v1/app/profiles/${encodeURIComponent(status.activeProfileId as string)}/refresh`, {
            noWait: false,
          }),
        'profile refreshed',
      );
    },
    'proxies.test-group': async () => {
      await invokeAction(
        viewOf('proxies.test-group', nodes.group),
        async () => {
          const result = await nodes.test(status.activeGenerationId);
          if (!result.ok) throw new Error(result.error.message);
          setNodeRows(result.data);
          return result.data;
        },
        'group tested',
      );
    },
    'proxies.select-node': async () => {
      if (contentCursor !== null) nodes.focus(contentCursor);
      await invokeAction(
        viewOf('proxies.select-node', contentCursor),
        async () => {
          const result = await nodes.select();
          if (!result.ok) throw new Error(result.error.message);
          return result.data;
        },
        'node selected',
      );
      await loadNodes();
    },
    'proxies.filter': () =>
      openOverlay({
        kind: 'input',
        title: 'Filter nodes',
        hint: 'case-insensitive name',
        value: nodeFilter,
        onSubmit: (value) => {
          setNodeFilter(value);
          updateCursor(null);
        },
      }),
    'proxies.next-group': async () => {
      const index = nodeGroups.indexOf(nodes.group);
      const next = nodeGroups[(index + 1) % Math.max(1, nodeGroups.length)];
      if (next === undefined) return;
      await nodes.setGroup(next);
      setNodeRows(
        nodes.targets().map((target) => ({
          key: target.key,
          name: target.name,
          delayMs: null,
          status: 'untested' as const,
        })),
      );
      updateCursor(null);
    },
    'proxies.sort': async () => {
      nodes.sort = nodes.sort === 'name' ? 'latency' : 'name';
      setNodeSort(nodes.sort);
      setNodeRows(
        nodes.targets().map((target) =>
          nodes.results.get(target.key) ?? {
            key: target.key,
            name: target.name,
            delayMs: null,
            status: 'untested' as const,
          },
        ),
      );
    },
    'profile.add-subscription': () => {
      const form = (
        values: readonly string[],
        cursor: number,
        error: string | null,
        busy: boolean,
      ) =>
        openOverlay({
          kind: 'form',
          title: '添加订阅',
          fields: [
            {
              label: '名称',
              value: values[0] ?? '',
              hint: '必填；不能与现有配置重名',
            },
            {
              label: '订阅 URL',
              value: values[1] ?? '',
              hint: 'http(s)://…；凭据只用于本次导入，不会回显',
            },
          ],
          cursor,
          error,
          busy,
          onSubmit: (submitted) => submit(submitted),
        });
      function submit(values: readonly string[]): void {
        const name = (values[0] ?? '').trim();
        const url = (values[1] ?? '').trim();
        const fail = (message: string, cursor = 1): void => {
          form(values, cursor, message, false);
        };
        if (name === '') return fail('名称不能为空', 0);
        if (status.profiles.some((profile) => profile.name === name)) {
          return fail(`已存在同名配置：${name}`, 0);
        }
        if (url === '') return fail('订阅 URL 不能为空');
        let parsed: URL;
        try {
          parsed = new URL(url);
        } catch {
          return fail('URL 无法解析');
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return fail('只支持 http(s) 订阅链接');
        }
        // Read-only while the import runs: a second Enter must not import twice.
        form(values, 1, null, true);
        void (async () => {
          try {
            await request('POST', '/v1/app/profiles', { name, url });
            closeOverlay();
            // The import adds a profile; it does not switch to it.
            setFeedback({ tone: 'success', text: `已添加配置 ${name}（未切换）` });
            await loadPage('profiles');
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            form(values, 1, redactUrl(message, url), false);
          }
        })();
      }
      form(['', ''], 0, null, false);
    },
    'profile.use': () => useProfile(viewOf('profile.use', selectedProfile)),
    'profile.schedule.edit': () =>
      openOverlay({
        kind: 'input',
        title: 'Refresh interval (seconds)',
        hint: '300–604800; Enter stages the draft, Esc keeps the saved value',
        value:
          draft?.profileId === selectedProfile && draft.value !== ''
            ? draft.value
            : detail?.schedule.intervalSeconds === null ||
                detail?.schedule.intervalSeconds === undefined
              ? ''
              : String(detail.schedule.intervalSeconds),
        onSubmit: (value) => {
          if (selectedProfile === null) return;
          const interval = Number(value.trim());
          if (!Number.isInteger(interval) || interval < 300 || interval > 604_800) {
            setDraft({
              profileId: selectedProfile,
              value,
              saved: false,
              valid: false,
              message: 'interval must be an integer between 300 and 604800 seconds',
            });
            setFeedback({ tone: 'danger', text: 'schedule: interval is invalid' });
            return;
          }
          setDraft({
            profileId: selectedProfile,
            value: String(interval),
            saved: false,
            valid: true,
            message: null,
          });
          // Saving is explicit: the draft stays unsaved until the user presses
          // Enter on the Save action.
          setActionCursor('profile.save');
          focus.focus('actions', 'profile.save');
          setFeedback({
            tone: 'muted',
            text: `draft: ${String(interval)}s (unsaved); Enter on Save schedule commits it`,
          });
        },
      }),
    'profile.save': async () => {
      if (selectedProfile === null) return;
      const value = draft?.profileId === selectedProfile ? draft.value : '';
      const interval = Number(value);
      if (!Number.isInteger(interval) || interval < 300 || interval > 604_800) {
        setDraft({
          profileId: selectedProfile,
          value,
          saved: false,
          valid: false,
          message: 'interval must be an integer between 300 and 604800 seconds',
        });
        setFeedback({ tone: 'danger', text: 'schedule: interval is invalid' });
        return;
      }
      await invokeAction(
        viewOf('profile.save', selectedProfile),
        () =>
          request('POST', `/v1/app/profiles/${encodeURIComponent(selectedProfile)}/schedule`, {
            intervalSeconds: interval,
            expectedRevision: status.revision,
          }),
        'schedule saved',
      );
      await loadSelected(selectedProfile);
      setDraft({
        profileId: selectedProfile,
        value,
        saved: true,
        valid: true,
        message: null,
      });
    },
    'profile.refresh': async () => {
      if (selectedProfile === null) return;
      await invokeAction(
        viewOf('profile.refresh', selectedProfile),
        () =>
          request('POST', `/v1/app/profiles/${encodeURIComponent(selectedProfile)}/refresh`, {
            noWait: false,
          }),
        'profile refreshed',
      );
      await loadSelected(selectedProfile);
    },
    'profile.override.import': () =>
      openOverlay({
        kind: 'input',
        title: 'Import script (absolute path)',
        hint: 'the file is read once and stored as a managed asset',
        value: '',
        onSubmit: async (value) => {
          if (selectedProfile === null || value.trim() === '') return;
          await invokeAction(
            viewOf('profile.override.import', selectedProfile),
            async () => {
              let bytes: Buffer;
              try {
                bytes = readFileSync(value.trim());
              } catch (error) {
                throw new Error(`cannot read ${value.trim()}: ${messageOf(error)}`);
              }
              return request(
                'POST',
                `/v1/app/profiles/${encodeURIComponent(selectedProfile)}/overrides/import`,
                { kind: 'script', bytesBase64: bytes.toString('base64') },
              );
            },
            'script imported (still unbound)',
          );
          await loadSelected(selectedProfile);
        },
      }),
    'profile.override.bind': () =>
      openOverlay({
        kind: 'input',
        title: 'Bind asset id',
        hint: overrideAssetList.length === 0
          ? 'no assets yet; import a script first'
          : `assets: ${overrideAssetList.map((asset) => `${asset.assetId.slice(0, 10)} (${asset.kind})`).join(', ')}`,
        value: '',
        onSubmit: async (value) => {
          if (selectedProfile === null || value.trim() === '') return;
          await invokeAction(
            viewOf('profile.override.bind', selectedProfile),
            () =>
              request(
                'POST',
                `/v1/app/profiles/${encodeURIComponent(selectedProfile)}/overrides/bind`,
                { asset: value.trim() },
              ),
            'asset bound',
          );
          await loadSelected(selectedProfile);
        },
      }),
    'profile.override.disable': async () => {
      if (selectedProfile === null) return;
      await invokeAction(
        viewOf('profile.override.disable', selectedProfile),
        () =>
          request(
            'POST',
            `/v1/app/profiles/${encodeURIComponent(selectedProfile)}/overrides/disable`,
            {},
          ),
        'override disabled (asset kept)',
      );
      await loadSelected(selectedProfile);
    },
    'profile.override.preview': async () => {
      if (selectedProfile === null) return;
      const asset = overrideBound.assetId;
      if (asset === null) {
        setFeedback({ tone: 'warning', text: 'bind an asset before previewing' });
        return;
      }
      await invokeAction(
        viewOf('profile.override.preview', selectedProfile),
        async () => {
          const preview = await request<Record<string, unknown>>(
            'POST',
            `/v1/app/profiles/${encodeURIComponent(selectedProfile)}/overrides/preview`,
            { asset, runScript: false },
          );
          openOverlay({
            kind: 'details',
            title: `Override preview ${asset.slice(0, 12)}`,
            text: overridePreviewText(preview),
            sensitive: true,
            offset: 0,
            copied: null,
          });
          return preview;
        },
        'preview ready',
      );
    },
    'profile.override.follow': async () => {
      if (selectedProfile === null) return;
      const next = !(overrideFollowStatus?.enabled ?? false);
      await invokeAction(
        viewOf('profile.override.follow', selectedProfile),
        () =>
          request(
            'POST',
            `/v1/app/profiles/${encodeURIComponent(selectedProfile)}/overrides/follow`,
            { enabled: next },
          ),
        next
          ? 'following the recorded source (applies on the next generation)'
          : 'stopped following the source (bound copy kept)',
      );
      await loadSelected(selectedProfile);
    },
    'profile.remove': () => {
      if (selectedProfile === null) return;
      const target = selectedProfile;
      openConfirm({
        title: 'Remove profile',
        question: `Delete ${detail?.name ?? target}? This cannot be undone.`,
        impacts: [],
        confirmLabel: 'Remove profile',
        run: async () => {
          await invokeAction(
            viewOf('profile.remove', target),
            () => request('DELETE', `/v1/app/profiles/${encodeURIComponent(target)}`),
            'profile deleted',
          );
          setSelectedProfile(null);
          setDetail(null);
          setPlan(null);
          await loadProfiles();
        },
      });
    },
    'connections.detail': () => {
      if (connectionRows.length === 0) {
        setFeedback({ tone: 'warning', text: 'no connection selected' });
        return;
      }
      setConnectionDetailOpen(!connectionDetailOpen);
    },
    'connections.filter': () =>
      openOverlay({
        kind: 'input',
        title: 'Filter connections',
        hint: 'host, destination, rule or chain',
        value: connectionFilter,
        onSubmit: (value) => {
          setConnectionFilter(value);
          updateCursor(null);
        },
      }),
    'connections.close': async () => {
      // Only the connection the cursor is on. Falling back to the first row
      // meant that a refresh which removed the selection made `x` close an
      // unrelated connection.
      // A `null` cursor is not a guess: the list draws its marker on the first
      // row, so that row is what the screen offers. A cursor pointing at a row
      // that no longer exists refuses instead of closing a neighbour.
      const target =
        connectionModel.rows.find((row) => row.key === contentCursor) ??
        (contentCursor === null ? connectionModel.rows[0] : undefined);
      if (target === undefined) {
        setFeedback({
          tone: 'warning',
          text:
            connectionModel.rows.length === 0
              ? 'no connection selected'
              : '所选连接已消失；未关闭任何连接',
        });
        return;
      }
      const index = connectionRows.findIndex((row) => row.id === target.key);
      if (index >= 0) connections.focus(index);
      await invokeAction(
        viewOf('connections.close', target.key),
        async () => {
          const result = await connections.closeSelected();
          if (!result.ok) throw new Error(result.error.message);
          return result.data;
        },
        'connection closed',
      );
      updateCursor(target.key);
      await loadPage('connections');
    },
    'connections.close-all': () =>
      openConfirm({
        title: 'Close all',
        question: 'Close every active connection?',
        impacts: [],
        confirmLabel: 'Close all',
        run: async () => {
          await invokeAction(
            viewOf('connections.close-all'),
            async () => {
              const result = await connections.closeAll();
              if (!result.ok) throw new Error(result.error.message);
              return result.data;
            },
            'connections closed',
          );
          await loadPage('connections');
        },
      }),
    'logs.filter': () =>
      openOverlay({
        kind: 'input',
        title: 'Filter logs',
        hint: 'case-insensitive text',
        value: logFilter,
        onSubmit: (value) => {
          setLogFilter(value);
          setLogsOffset(0);
        },
      }),
    'logs.pause': () => {
      if (logsPaused) {
        setLogViewport(false, 0);
        setFeedback({ tone: 'muted', text: '已恢复跟随' });
      } else {
        setLogViewport(true, logsOffset);
        setFeedback({ tone: 'muted', text: '已暂停；j/k 滚动，空格恢复跟随' });
      }
    },
    'logs.clear': () => {
      // View-only: the daemon keeps its log history and the app never deletes it.
      setLogRows([]);
      setLogsViewCleared(true);
      setLogViewport(true, 0);
      setFeedback({ tone: 'success', text: '本地视图已清空，后台历史保留' });
    },
    'logs.level': () =>
      openOverlay({
        kind: 'input',
        title: 'Log level',
        hint: 'debug, info, warning, error or silent',
        value: '',
        onSubmit: async (value) => {
          await invokeAction(
            viewOf('logs.level'),
            async () => {
              const result = await logs.setLevel(value);
              if (!result.ok) throw new Error(result.error.message);
              return result.data;
            },
            `log level: ${value}`,
          );
        },
      }),
    'activity.filter': () => {
      const order: readonly ('all' | 'active' | 'failed' | 'succeeded')[] = [
        'all',
        'active',
        'failed',
        'succeeded',
      ];
      const next = order[(order.indexOf(activityFilter) + 1) % order.length] ?? 'all';
      setActivityFilter(next);
      updateCursor(null);
      setActivityOffset(0);
    },
    'activity.next-page': async () => {
      if (activityNextCursor === null) {
        setFeedback({ tone: 'muted', text: '没有更早的记录了' });
        return;
      }
      const current = activityStack[activityStack.length - 1] ?? null;
      setActivityStack([...activityStack, current]);
      updateCursor(null);
      setActivityDetailOpen(false);
      await loadActivityPage(activityNextCursor);
    },
    'activity.prev-page': async () => {
      if (activityStack.length === 0) {
        setFeedback({ tone: 'muted', text: '已经是最新一页' });
        return;
      }
      const stack = activityStack.slice(0, -1);
      const target = activityStack[activityStack.length - 1] ?? null;
      setActivityStack(stack);
      updateCursor(null);
      setActivityDetailOpen(false);
      await loadActivityPage(target);
    },
    'activity.detail': () => {
      const row = activityPageModel.operations.find(
        (entry) => entry.operationId === activityPageModel.selectedId,
      );
      if (row === undefined) {
        setFeedback({ tone: 'warning', text: 'no operation to inspect' });
        return;
      }
      if (activityDetailOpen) {
        setActivityDetailOpen(false);
        return;
      }
      // The daily page has its own detail pane (wide: always visible). A modal
      // over it repeated the same fields in English and hid the list.
      setActivityDetailOpen(true);
    },
    'activity.cancel': () => {
      const row = activityPageModel.operations.find(
        (entry) => entry.operationId === activityPageModel.selectedId,
      );
      if (row === undefined || !isCancellable(row)) {
        setFeedback({ tone: 'warning', text: 'only a running operation can be cancelled' });
        return;
      }
      openConfirm({
        title: 'Cancel operation',
        question: `Cancel ${row.kind} ${row.operationId.slice(0, 12)}?`,
        impacts: [],
        confirmLabel: 'Cancel operation',
        run: async () => {
          await invokeAction(
            viewOf('activity.cancel', row.operationId),
            // Cancel the row the operator is looking at by id. The workflow's
            // own selection belongs to its last `load()`, which the paged
            // reader no longer calls.
            () => request('POST', `/v1/operations/${encodeURIComponent(row.operationId)}/cancel`),
            'cancel requested',
          );
          await loadPage('activity');
        },
      });
    },
    'system.mode': async () => {
      const order: readonly ('rule' | 'global' | 'direct')[] = ['rule', 'global', 'direct'];
      const next = order[(order.indexOf(modeDraft) + 1) % order.length] ?? 'rule';
      setModeDraft(next);
      setModeSaved(false);
      await invokeAction(
        viewOf('system.mode'),
        () => request('POST', '/v1/app/mode', { mode: next }),
        `mode: ${next}`,
      );
      setMode(next);
      setModeSaved(true);
      await loadPage('system');
    },
    'system.save': async () => {
      await invokeAction(
        viewOf('system.save'),
        () => request('POST', '/v1/app/mode', { mode: modeDraft }),
        'settings saved',
      );
      setModeSaved(true);
      await loadPage('system');
    },
    'system.restart': () =>
      openConfirm({
        title: 'Restart core',
        question: 'Restart the core service now? Active connections drop.',
        impacts: ['active connections drop', 'the profile stays applied'],
        confirmLabel: 'Restart core',
        run: async () => {
          await invokeAction(
            viewOf('system.restart'),
            () => request('POST', '/v1/app/service/restart'),
            'core restart requested',
          );
          await loadPage('system');
        },
      }),
    'system.stop': () =>
      openConfirm({
        title: 'Stop core',
        question: 'Stop the core service? The proxy stops serving traffic.',
        impacts: ['the proxy stops serving traffic'],
        confirmLabel: 'Stop core',
        run: async () => {
          await invokeAction(
            viewOf('system.stop'),
            () => request('POST', '/v1/app/service/stop'),
            'core stop requested',
          );
          await loadPage('system');
        },
      }),
    'system.update': () =>
      openConfirm({
        title: 'Update core',
        question: 'Install the newest core in the saved channel?',
        impacts: ['the core is replaced and restarted'],
        confirmLabel: 'Update core',
        run: async () => {
          await invokeAction(
            viewOf('system.update'),
            () => request('POST', '/v1/app/core/update', { channel: null }),
            'core update requested',
          );
          await loadPage('system');
        },
      }),
    'system.rollback': () =>
      openConfirm({
        title: 'Roll back core',
        question: 'Roll back to the previously recorded core?',
        impacts: ['the core binary is replaced'],
        confirmLabel: 'Roll back',
        run: async () => {
          await invokeAction(
            viewOf('system.rollback'),
            () => request('POST', '/v1/app/core/rollback', { channel: null }),
            'core rollback requested',
          );
          await loadPage('system');
        },
      }),
  };

  const actions = actionsForPage(route);
  const cancelledRow = operations.find(
    (row) => row.operationId === (contentCursor ?? operations[0]?.operationId),
  );
  const disabled: Readonly<Record<string, string>> = {
    ...(route === 'activity' && (cancelledRow === undefined || !isCancellable(cancelledRow))
      ? { 'activity.cancel': 'only a running operation can be cancelled' }
      : {}),
    ...(route === 'profiles' && detail?.sourceKind === 'file'
      ? {
          'profile.schedule.edit':
            'local file profiles are not refreshable; add a URL subscription',
          'profile.save': 'local file profiles are not refreshable',
        }
      : {}),
  };
  for (const spec of actions) {
    if (handlers[spec.id] === undefined) {
      // A table entry without a handler is a wiring bug, not a silent no-op.
      throw new Error(`action ${spec.id} has no handler`);
    }
  }
  const registry = new ActionRegistry(
    actions.map((spec) => ({
      id: spec.id,
      label: spec.label,
      scope: route,
      ...(spec.accelerator === null ? {} : { shortcut: spec.accelerator }),
      enabled: disabled[spec.id] === undefined,
      ...(disabled[spec.id] === undefined ? {} : { disabledReason: disabled[spec.id] }),
      risk: spec.risk,
      feedback: spec.feedback,
      visible: true,
      run: () => {
        const handler = handlers[spec.id];
        if (handler !== undefined) void handler();
      },
    })),
  );
  const runRegistry = React.useCallback(
    (id: string): void => {
      void registry.invoke(id).then((result) => {
        if (!result.invoked && result.reason !== null) {
          setFeedback({ tone: 'warning', text: result.reason });
        }
      });
    },
    [registry],
  );
  const mapButton = (view: ReturnType<typeof registry.buttons>[number]): {
    id: string;
    label: string;
    accelerator: string | null;
    enabled: boolean;
    disabledReason: string | null;
    risk: (typeof view)['risk'];
    feedback: (typeof view)['feedback'];
  } => ({
    id: view.id,
    label: view.label,
    accelerator: view.accelerator,
    enabled: disabled[view.id] === undefined && view.enabled,
    disabledReason: disabled[view.id] ?? view.disabledReason,
    risk: view.risk,
    feedback: view.feedback,
  });
  // The legacy pages float the focused action to the front; the daily pages
  // keep the registry's declared order, so `j` walks a list that does not
  // rewrite itself under the cursor.
  const buttons = registry.buttons(route, actionCursor).map(mapButton);
  const dailyButtons = registry.buttons(route, null).map(mapButton);
  const focusedActionId =
    buttons.find((button) => button.id === actionCursor)?.id ?? buttons[0]?.id ?? null;



  // ---------------------------------------------------------------- input

  /**
   * One step of a clamped list cursor.
   *
   * The ends clamp rather than wrap, so a key that cannot move the cursor is
   * still a key the operator pressed: the caller answers it instead of letting
   * it die silently, because "nothing happened" is indistinguishable from a
   * broken key.
   */
  const stepWithin = <T,>(
    rows: readonly T[],
    current: T | null,
    delta: 1 | -1,
  ): { readonly value: T | null; readonly moved: boolean } | null => {
    if (rows.length === 0) return null;
    const index = current === null ? -1 : rows.indexOf(current);
    const next = Math.min(Math.max(0, (index < 0 ? 0 : index) + delta), rows.length - 1);
    return { value: rows[next] ?? null, moved: next !== index };
  };

  const EDGE_TEXT = { down: 'end of list', up: 'start of list' } as const;

  /** Say which edge was hit, and forget the notice once the cursor really moves. */
  const announceEdge = (delta: 1 | -1): void => {
    setFeedback({ tone: 'muted', text: delta > 0 ? EDGE_TEXT.down : EDGE_TEXT.up });
  };

  const clearEdgeNotice = (): void => {
    if (feedback !== null && (feedback.text === EDGE_TEXT.down || feedback.text === EDGE_TEXT.up)) {
      setFeedback(null);
    }
  };

  const scrollContent = (delta: 1 | -1): void => {
    if (route === 'proxies') {
      const step = stepWithin(filteredNodes.map((row) => row.key), contentCursor, delta);
      if (step === null) return;
      if (!step.moved) {
        announceEdge(delta);
        return;
      }
      clearEdgeNotice();
      updateCursor(step.value);
      return;
    }
    if (route === 'profiles') {
      const step = stepWithin(profiles.profiles.map((row) => row.profileId), selectedProfile, delta);
      if (step === null) return;
      if (!step.moved) {
        announceEdge(delta);
        return;
      }
      clearEdgeNotice();
      profileChosen.current = true;
      setSelectedProfile(step.value);
      return;
    }
    if (route === 'connections') {
      const step = stepWithin(connectionModel.rows.map((row) => row.key), contentCursor, delta);
      if (step === null) return;
      if (!step.moved) {
        announceEdge(delta);
        return;
      }
      clearEdgeNotice();
      updateCursor(step.value);
      return;
    }
    if (route === 'activity') {
      const keys = activityPageModel.operations
        .filter((row) =>
          activityFilter === 'all'
            ? true
            : activityFilter === 'active'
              ? isCancellable(row)
              : row.state === activityFilter,
        )
        .map((row) => row.operationId);
      const step = stepWithin(keys, contentCursor, delta);
      if (step === null) return;
      if (!step.moved) {
        announceEdge(delta);
        return;
      }
      clearEdgeNotice();
      updateCursor(step.value);
      setActivityDetailOpen(false);
      return;
    }
    if (route === 'logs') {
      const next = logsOffset - delta;
      if (delta > 0 && logsOffset === 0) {
        announceEdge(delta);
        return;
      }
      clearEdgeNotice();
      setLogViewport(true, next);
    }
  };

  useInput((input, key) => {
    // A frame below the supported minimum never dispatches an action: the
    // safety notice is all that exists. Only quitting is honoured.
    if (size.columns < 60 || size.rows < 18) {
      if (input === 'q' || (key.ctrl === true && input === 'c')) {
        if (props.onQuit === undefined) exit();
        else props.onQuit();
      }
      return;
    }
    if (moreMenu !== null) {
      const ids = dailyOverflow.map((action) => action.id);
      const at = moreMenu.cursor === null ? -1 : ids.indexOf(moreMenu.cursor);
      if (key.escape === true || input === 'q') {
        setMoreMenu(null);
        // Esc returns to the control that opened the menu.
        setActionCursor(MORE_ACTION_ID);
        return;
      }
      if (key.return === true) {
        const chosen = moreMenu.cursor;
        setMoreMenu(null);
        setActionCursor(MORE_ACTION_ID);
        if (chosen !== null) runRegistry(chosen);
        return;
      }
      if (input === 'j' || key.downArrow === true || key.tab === true) {
        const next = ids[Math.min(ids.length - 1, at + 1)] ?? null;
        setMoreMenu({ cursor: next });
        return;
      }
      if (input === 'k' || key.upArrow === true) {
        const next = ids[Math.max(0, (at < 0 ? 0 : at) - 1)] ?? null;
        setMoreMenu({ cursor: next });
        return;
      }
      // Nothing leaks to the page underneath.
      return;
    }

    if (overlay !== null) {
      if (overlay.kind === 'confirm') {
        if (key.escape === true) {
          closeOverlay();
        } else if (input === 'j' || input === 'k' || key.tab === true) {
          openOverlay({ ...overlay, confirmFocused: !overlay.confirmFocused });
        } else if (key.return === true) {
          const confirmed = overlay.confirmFocused;
          closeOverlay();
          if (confirmed) void overlay.run();
          else setFeedback({ tone: 'muted', text: 'cancelled' });
        }
        return;
      }
      if (overlay.kind === 'details') {
        if (key.escape === true || input === 'q') {
          closeOverlay();
        } else if (input === 'j' || key.downArrow === true) {
          openOverlay({ ...overlay, offset: overlay.offset + 1 });
        } else if (input === 'k' || key.upArrow === true) {
          openOverlay({ ...overlay, offset: Math.max(0, overlay.offset - 1) });
        } else if (input === 'c') {
          const model = detailsModel({
            title: overlay.title,
            text: overlay.text,
            sensitive: overlay.sensitive,
          });
          const result = copyToTerminal(model.lines.join('\n'), {
            write: (sequence) => {
              process.stdout.write(sequence);
            },
            isTty: props.tokens === undefined && process.stdout.isTTY === true,
          });
          openOverlay({ ...overlay, copied: result.outcome });
          setFeedback({ tone: 'muted', text: result.message });
        }
        return;
      }
      if (overlay.kind === 'input') {
        if (key.escape === true) {
          closeOverlay();
        } else if (key.return === true) {
          const value = overlay.value;
          closeOverlay();
          overlay.onSubmit(value);
        } else if (key.backspace === true || key.delete === true) {
          openOverlay({ ...overlay, value: overlay.value.slice(0, -1) });
        } else if (input !== '' && key.ctrl !== true && key.meta !== true) {
          openOverlay({ ...overlay, value: overlay.value + input });
        }
        return;
      }
      if (overlay.kind === 'form') {
        const fields = overlay.fields;
        const at = Math.max(0, Math.min(fields.length - 1, overlay.cursor));
        const field = fields[at];
        const edit = (value: string): void => {
          openOverlay({
            ...overlay,
            fields: fields.map((entry, index) => (index === at ? { ...entry, value } : entry)),
            error: null,
          });
        };
        if (key.escape === true) {
          closeOverlay();
          return;
        }
        // While the daemon is importing, the form is read-only: a second Enter
        // must not queue a second import.
        if (overlay.busy) return;
        if (key.tab === true || key.downArrow === true) {
          openOverlay({ ...overlay, cursor: (at + 1) % fields.length });
          return;
        }
        if (key.upArrow === true) {
          openOverlay({ ...overlay, cursor: (at - 1 + fields.length) % fields.length });
          return;
        }
        if (key.return === true) {
          if (at < fields.length - 1) {
            openOverlay({ ...overlay, cursor: at + 1 });
          } else {
            overlay.onSubmit(fields.map((entry) => entry.value));
          }
          return;
        }
        if (key.backspace === true || key.delete === true) {
          edit((field?.value ?? '').slice(0, -1));
          return;
        }
        if (input !== '' && key.ctrl !== true && key.meta !== true) {
          edit((field?.value ?? '') + input);
        }
        return;
      }

      if (overlay.kind === 'help') {
        const total = registry.list().length;
        if (key.escape === true || input === 'q' || key.return === true) {
          closeOverlay();
        } else if (input === 'j' || key.downArrow === true) {
          openOverlay({ ...overlay, cursor: Math.min(total - 1, overlay.cursor + 1) });
        } else if (input === 'k' || key.upArrow === true) {
          openOverlay({ ...overlay, cursor: Math.max(0, overlay.cursor - 1) });
        }
        return;
      }
      const matches = registry.search(overlay.query, route);
      if (key.escape === true) {
        closeOverlay();
      } else if (key.return === true) {
        const chosen = matches[overlay.cursor];
        closeOverlay();
        if (chosen !== undefined) runRegistry(chosen.id);
      } else if (key.upArrow === true) {
        openOverlay({ ...overlay, cursor: Math.max(0, overlay.cursor - 1) });
      } else if (key.downArrow === true) {
        openOverlay({ ...overlay, cursor: Math.min(matches.length - 1, overlay.cursor + 1) });
      } else if (key.backspace === true || key.delete === true) {
        openOverlay({ ...overlay, query: overlay.query.slice(0, -1), cursor: 0 });
      } else if (input !== '' && key.ctrl !== true && key.meta !== true) {
        openOverlay({ ...overlay, query: overlay.query + input, cursor: 0 });
      }
      return;
    }

    const command = focus.decide(
      { input, key },
      { accelerators: registry.acceleratorsFor(route), lastPage: PAGE_TABLE.length },
    );
    if (command === null) return;
    switch (command.kind) {
      case 'navigate': {
        const page = PAGE_BY_NUMBER[String(command.index)];
        if (page !== undefined) {
          goTo(page);
        }
        return;
      }
      case 'help':
        openOverlay({ kind: 'help', cursor: 0 });
        return;
      case 'search':
        openOverlay({ kind: 'search', query: '', cursor: 0 });
        return;
      case 'quit':
        if (props.onQuit === undefined) exit();
        else props.onQuit();
        return;
      case 'cycle':
        focus.cycle(command.delta);
        repaint();
        return;
      case 'move': {
        if (focus.region === 'content') {
          scrollContent(command.delta);
        } else if (focus.region === 'navigation') {
          const index = PAGE_TABLE.findIndex((page) => page.id === navCursor);
          const next = (index + command.delta + PAGE_TABLE.length) % PAGE_TABLE.length;
          const page = PAGE_TABLE[next];
          if (page !== undefined) setNavCursor(page.id);
        } else {
          // The daily pages expose their bar as what is visible plus the
          // overflow control; the legacy pages keep the plain button list.
          const items = dailyRoute ? dailyCursorItems : buttons.map((button) => button.id);
          const index = items.indexOf(
            dailyRoute ? (dailyFocusedActionId ?? '') : (focusedActionId ?? actionCursor ?? ''),
          );
          const next = Math.min(
            Math.max(0, (index < 0 ? 0 : index) + command.delta),
            Math.max(0, items.length - 1),
          );
          setActionCursor(items[next] ?? null);
        }
        repaint();
        return;
      }
      case 'activate': {
        if (focus.region === 'navigation') {
          goTo(navCursor);
          focus.focus('content', null);
          repaint();
          return;
        }
        if (focus.region === 'actions') {
          if (dailyRoute && dailyFocusedActionId === MORE_ACTION_ID) {
            setMoreMenu({ cursor: dailyOverflow[0]?.id ?? null });
            return;
          }
          const target = dailyRoute ? dailyFocusedActionId : focusedActionId;
          if (target !== null) runRegistry(target);
          return;
        }
        if (route === 'proxies') {
          void registry.invoke('proxies.select-node');
          return;
        }
        if (route === 'profiles') {
          setDetailOpen(true);
          repaint();
        }
        // Enter is advertised as the detail action on these pages; only the
        // proxies/profiles branches existed, so the footer promised an action
        // that did nothing.
        if (route === 'connections') {
          void registry.invoke('connections.detail');
          return;
        }
        if (route === 'activity') {
          void registry.invoke('activity.detail');
          return;
        }
        return;
      }
      case 'close': {
        if (command.scope === 'page' && detailOpen) {
          setDetailOpen(false);
          repaint();
          return;
        }
        if (command.scope === 'page' && connectionDetailOpen) {
          setConnectionDetailOpen(false);
          repaint();
          return;
        }
        if (command.scope === 'page' && activityDetailOpen) {
          setActivityDetailOpen(false);
          repaint();
        }
        return;
      }
      case 'accelerator': {
        const owner = registry.acceleratorOwner(command.key, route);
        if (owner !== null) runRegistry(owner.id);
        return;
      }
      case 'text':
      case 'backspace':
        return;
    }
  });

  // -------------------------------------------------------------- screens

  const layout = frameLayout(size.columns, size.rows, {
    banner:
      offline !== null ||
      status.recoveryBlocked ||
      // The log page turns a dead controller log stream into a banner; the
      // frame has to reserve the row for it.
      (route === 'logs' && logsStreamError !== null),
    feedback: feedback !== null,
  });

  const filteredNodes =
    nodeFilter.trim() === ''
      ? nodeRows
      : nodeRows.filter((row) => row.name.toLowerCase().includes(nodeFilter.trim().toLowerCase()));

  const currentName =
    typeof nodes.groups[nodes.group]?.['now'] === 'string'
      ? String(nodes.groups[nodes.group]?.['now'])
      : null;

  // `activeGenerationId` is derived here, at render time, from the status the
  // page just read. The profile payload knows only this profile's own apply
  // outcome, so a profile that was switched away from keeps saying `applied`
  // and would otherwise claim its own generation is the active one.
  const detailOfPage =
    detail === null
      ? null
      : {
          ...detail,
          activeGenerationId:
            status.activeProfileId !== null &&
            status.activeProfileId === detail.profileId
              ? status.activeGenerationId
              : null,
        };

  const overview = overviewModel({
    status,
    statusLoaded,
    error: offline === null ? null : { message: offline },
    plan,
    mode,
    connections: connectionCount,
    detail: detailOfPage,
    proxy: {
      group: nodes.group === '' ? null : nodes.group,
      node: currentName,
      delayMs: nodeRows.find((row) => row.name === currentName)?.delayMs ?? null,
      testedAt: round.kind === 'done' ? round.finishedAt : null,
      stale: nodes.isStale(status.activeGenerationId),
    },
    exit:
      exitRecord === null
        ? null
        : {
            ip: exitRecord.value,
            checkedAt: exitRecord.checkedAt,
            stale: exitIpStale(exitRecord, status.activeGenerationId, status.revision),
            sourcesDisagree: exitRecord.value.includes('disagree'),
          },
    activity: operations.slice(0, 3).map((row) => ({
      kind: row.kind,
      state: row.state,
      at: row.acceptedAt,
    })),
    loadedAt: null,
  });

  const proxies = proxiesModel({
    group: {
      name: nodes.group === '' ? 'none' : nodes.group,
      type: String(nodes.groups[nodes.group]?.['type'] ?? 'unknown'),
      currentKey:
        currentName === null || nodes.group === '' ? null : `${nodes.group}/${currentName}`,
      currentName,
      nodeCount: filteredNodes.length,
    },
    groups: nodeGroups,
    nodes: filteredNodes,
    focusedKey: contentCursor,
    testedAt:
      round.kind === 'done' ? round.finishedAt : round.kind === 'accepted' ? round.acceptedAt : null,
    testedGroup: nodes.group === '' ? null : nodes.group,
    stale: nodes.isStale(status.activeGenerationId),
    error: null,
    round:
      round.kind === 'pending'
        ? { state: 'idle', scope: nodes.group, elapsedMs: null }
        : round.kind === 'accepted'
          ? { state: 'testing', scope: nodes.group, elapsedMs: round.elapsedMs }
          : round.kind === 'done'
            ? { state: 'done', scope: nodes.group, elapsedMs: round.elapsedMs }
            : round.kind === 'failed'
              ? { state: 'cancelled', scope: nodes.group, elapsedMs: null }
              : { state: 'idle', scope: nodes.group, elapsedMs: null },
    canTest: nodes.group !== '' && offline === null,
    testReason: nodes.group === '' ? 'no group' : offline !== null ? 'daemon offline' : null,
    filter: nodeFilter,
    sort: nodeSort,
  });

  const confirmDialog =
    overlay?.kind === 'confirm'
      ? {
          open: true,
          title: overlay.title,
          question: overlay.question,
          impacts: overlay.impacts,
          confirmLabel: overlay.confirmLabel,
          confirmFocused: overlay.confirmFocused,
        }
      : null;
  const profiles = profilesModel({
    status,
    selectedId: selectedProfile,
    detail: detailOfPage,
    plan,
    draft:
      draft === null
        ? null
        : {
            intervalSeconds: draft.value,
            saved: draft.saved,
            valid: draft.valid,
            message: draft.message,
          },
    readError: offline,
    confirm: confirmDialog,
    binding: overrideBound,
    conventionalScript: overrideConventionalScript,
    scriptApply: overrideScriptApplyStatus,
    follow: overrideFollowStatus,
  });
  const pageBanner =
    offline !== null
      ? ({ tone: 'danger', text: `daemon offline: ${offline}` } as const)
      : status.recoveryBlocked
        ? ({ tone: 'danger', text: 'recovery required' } as const)
        : null;
  const screenFeedback =
    feedback === null ? null : { tone: feedback.tone, text: feedback.text };

  const connectionModel = connectionsModel({
    rows: connectionRows.map((row) => ({
      key: row.id,
      host: row.host,
      destination: row.destination,
      rule: row.rule,
      chains: row.chains,
      download: row.download,
      upload: row.upload,
      trafficReported: row.trafficReported ?? true,
    })),
    filter: connectionFilter,
    selectedKey: contentCursor,
    detailOpen: connectionDetailOpen,
    loadedAt: connectionsLoadedAt,
    stale: connectionsError !== null && connectionRows.length > 0,
    error: connectionsError,
    loading: connectionsLoading,
  });

  const logsPageModel = logsModel({
    rows: logRows.map((row) => ({ time: row.time, type: row.type, payload: row.payload })),
    filter: logFilter,
    paused: logsPaused,
    following: !logsPaused,
    stale: logsError !== null && logRows.length > 0,
    error: logsError,
    streamError: logsStreamError,
    loadedAt: logsLoadedAt,
    offset: logsOffset,
    total: logTotal === 0 ? logRows.length : logTotal,
  });

  const activityPageModel = activityModel({
    payload: { operations },
    filter: activityFilter,
    selectedId: contentCursor ?? operations[0]?.operationId ?? null,
    detailOpen: activityDetailOpen,
    linkedId: linkedOperationId,
    stale: activityError !== null && operations.length > 0,
    error: activityError,
    loadedAt: activityLoadedAt,
    offset: activityOffset,
  });

  const systemPageModel = systemModel({
    status,
    raw: rawStatus,
    mode: mode === 'rule' || mode === 'global' || mode === 'direct' ? mode : 'unknown',
    modeDraft,
    modeSaved,
    plan,
    exitIp: exitRecord?.value ?? null,
    doctor,
    problem: systemProblem ?? offline,
    loading: systemLoading,
    loadedAt: systemLoadedAt,
    diskUsedBytes: status.disk?.usedBytes ?? null,
    diskFreeBytes: status.disk?.freeBytes ?? null,
  });

  // The approved Chinese components render from the models above, mapped in
  // `daily-view.ts`. Production and the preview fixture therefore build the
  // same model for the same data, which is what makes the frame comparison in
  // `test/tui-production-daily.test.mjs` a real equivalence check.
  const dailyActions = toDailyActions(dailyButtons);
  // The `更多` control is an item in the action region, not a hint: the cursor
  // can reach it, Enter opens it, and it counts exactly what it hides.
  const dailyFit = fitDailyActions(dailyActions, layout.contentColumns);
  const dailyOverflow = dailyActions.slice(dailyFit.visible.length);
  const dailyCursorItems = [
    ...dailyFit.visible.map((action) => action.id),
    ...(dailyOverflow.length === 0 ? [] : [MORE_ACTION_ID]),
  ];
  const dailyFocusedActionId =
    focus.region !== 'actions'
      ? null
      : dailyCursorItems.includes(actionCursor ?? '')
        ? actionCursor
        : (dailyCursorItems[0] ?? null);
  const dailyMore =
    moreMenu !== null
      ? { open: true, focus: 'menu' as const, focusedId: moreMenu.cursor }
      : dailyFocusedActionId === MORE_ACTION_ID
        ? { open: false, focus: 'button' as const, focusedId: null }
        : null;
  const dailyNow = now().toISOString();
  const dailyOverview = dailyOverviewView({
    now: dailyNow,
    model: overview,
    sampledAt: status.traffic?.sampledAt ?? null,
    check: startupExit,
    exit: exitRecord,
    sampleStale: offline !== null && statusLoaded,
  });
  const dailyProxies = dailyProxiesView({
    model: proxies,
    groups: proxiesGroups({ groups: nodes.groups, current: nodes.group }),
    focusedNodeKey: focus.region === 'content' ? contentCursor : null,
  });
  const dailyLogs = dailyLogsView({ model: logsPageModel, viewCleared: logsViewCleared });
  const dailyActivity = dailyActivityView({
    model: activityPageModel,
    total: activityTotal,
    page: {
      index: activityStack.length + 1,
      hasNext: activityNextCursor !== null,
      hasPrevious: activityStack.length > 0,
    },
    loading: activityLoading,
  });
  const dailySystem = dailySystemView({ model: systemPageModel });
  const dailyConnections = dailyConnectionsView({
    model: connectionModel,
    detailOpen: connectionDetailOpen,
  });
  const dailyProfiles = dailyProfilesView({
    model: profiles,
    now: dailyNow,
    detailOpen: detailOpen || layout.mode === 'wide',
    focusedProfileId: selectedProfile,
  });

  const pageBody = ((): React.ReactElement => {
    if (route === 'overview') {
      return h(DailyOverviewScreen, {
        layout,
        navigation: dailyNavigation(),
        activePage: route,
        focusedNavId: focus.region === 'navigation' ? navCursor : null,
        banner:
          offline !== null
            ? { tone: 'danger' as const, text: `daemon offline: ${offline}` }
            : status.recoveryBlocked
              ? { tone: 'danger' as const, text: 'recovery required' }
              : null,
        actions: dailyActions,
        focusedActionId: dailyFocusedActionId,
        more: dailyMore,
        feedback: feedback === null ? null : { tone: feedback.tone, text: feedback.text },
        model: dailyOverview,
      });
    }
    if (route === 'proxies') {
      return h(DailyProxiesScreen, {
        layout,
        navigation: dailyNavigation(),
        activePage: route,
        focusedNavId: focus.region === 'navigation' ? navCursor : null,
        banner:
          offline !== null
            ? { tone: 'danger' as const, text: `daemon offline: ${offline}` }
            : status.recoveryBlocked
              ? { tone: 'danger' as const, text: 'recovery required' }
              : null,
        actions: dailyActions,
        focusedActionId: dailyFocusedActionId,
        more: dailyMore,
        feedback: feedback === null ? null : { tone: feedback.tone, text: feedback.text },
        model: dailyProxies,
      });
    }
    if (route === 'profiles') {
      return h(DailyProfilesScreen, {
        layout,
        navigation: dailyNavigation(),
        activePage: route,
        focusedNavId: focus.region === 'navigation' ? navCursor : null,
        banner:
          offline !== null
            ? { tone: 'danger' as const, text: `daemon offline: ${offline}` }
            : status.recoveryBlocked
              ? { tone: 'danger' as const, text: 'recovery required' }
              : null,
        actions: dailyActions,
        focusedActionId: dailyFocusedActionId,
        more: dailyMore,
        feedback: feedback === null ? null : { tone: feedback.tone, text: feedback.text },
        model: dailyProfiles,
      });
    }
    if (route === 'connections') {
      return h(DailyConnectionsScreen, {
        layout,
        navigation: dailyNavigation(),
        activePage: route,
        focusedNavId: focus.region === 'navigation' ? navCursor : null,
        banner:
          offline !== null
            ? { tone: 'danger' as const, text: `daemon offline: ${offline}` }
            : status.recoveryBlocked
              ? { tone: 'danger' as const, text: 'recovery required' }
              : null,
        actions: dailyActions,
        focusedActionId: dailyFocusedActionId,
        more: dailyMore,
        feedback: feedback === null ? null : { tone: feedback.tone, text: feedback.text },
        model: dailyConnections,
      });
    }
    if (route === 'logs') {
      return h(DailyLogsScreen, {
        layout,
        navigation: dailyNavigation(),
        activePage: route,
        focusedNavId: focus.region === 'navigation' ? navCursor : null,
        banner:
          offline !== null
            ? { tone: 'danger' as const, text: `daemon offline: ${offline}` }
            : status.recoveryBlocked
              ? { tone: 'danger' as const, text: 'recovery required' }
              : null,
        actions: dailyActions,
        focusedActionId: dailyFocusedActionId,
        more: dailyMore,
        feedback: feedback === null ? null : { tone: feedback.tone, text: feedback.text },
        model: dailyLogs,
      });
    }
    if (route === 'activity') {
      return h(DailyActivityScreen, {
        layout,
        navigation: dailyNavigation(),
        activePage: route,
        focusedNavId: focus.region === 'navigation' ? navCursor : null,
        banner:
          offline !== null
            ? { tone: 'danger' as const, text: `daemon offline: ${offline}` }
            : status.recoveryBlocked
              ? { tone: 'danger' as const, text: 'recovery required' }
              : null,
        actions: dailyActions,
        focusedActionId: dailyFocusedActionId,
        more: dailyMore,
        feedback: feedback === null ? null : { tone: feedback.tone, text: feedback.text },
        model: dailyActivity,
      });
    }
    return h(DailySystemScreen, {
      layout,
      navigation: dailyNavigation(),
      activePage: route,
      focusedNavId: focus.region === 'navigation' ? navCursor : null,
      banner:
        offline !== null
          ? { tone: 'danger' as const, text: `daemon offline: ${offline}` }
          : status.recoveryBlocked
            ? { tone: 'danger' as const, text: 'recovery required' }
            : null,
      actions: dailyActions,
      focusedActionId: dailyFocusedActionId,
      more: dailyMore,
      feedback: feedback === null ? null : { tone: feedback.tone, text: feedback.text },
      model: dailySystem,
    });
  })();

  const overlayBody = ((): React.ReactElement | null => {
    if (overlay === null) return null;
    if (overlay.kind === 'confirm') {
      return h(ConfirmDialog, {
        title: overlay.title,
        question: overlay.question,
        impacts: overlay.impacts,
        confirmLabel: overlay.confirmLabel,
        confirmFocused: overlay.confirmFocused,
        width: layout.contentColumns,
      });
    }
    if (overlay.kind === 'details') {
      const model = detailsModel({
        title: overlay.title,
        text: overlay.text,
        sensitive: overlay.sensitive,
      });
      return h(DetailsDialog, {
        title: model.title,
        lines: model.lines,
        width: layout.contentColumns,
        height: Math.max(5, layout.regions.content),
        offset: overlay.offset,
        sensitive: model.sensitive,
        copied:
          overlay.copied === 'sensitive' ? 'unavailable' : overlay.copied,
      });
    }
    if (overlay.kind === 'input') {
      return h(
        Box,
        { flexDirection: 'column', width: layout.contentColumns },
        h(TextField, {
          label: overlay.title,
          value: overlay.value,
          focused: true,
          hint: overlay.hint,
          width: layout.contentColumns,
        }),
        h(Line, { tone: 'muted', width: layout.contentColumns }, 'Enter confirms · Esc cancels'),
      );
    }
    if (overlay.kind === 'help') {
      const views = registry.help(route);
      return h(
        Box,
        {
          flexDirection: 'column',
          width: layout.contentColumns,
          height: layout.regions.content,
          overflow: 'hidden',
        },
        h(Line, { key: 'help-title', tone: 'sectionTitle', width: layout.contentColumns, bold: true }, 'Help'),
        ...views.slice(0, Math.max(1, layout.regions.content - 2)).map((view, index) =>
          h(
            Line,
            {
              key: view.id,
              tone: index === overlay.cursor ? 'focus' : 'text',
              width: layout.contentColumns,
            },
            `${index === overlay.cursor ? '>' : ' '} ${view.label}${
              view.accelerator === null ? '' : ` (${view.accelerator})`
            }`,
          ),
        ),
      );
    }
    if (overlay.kind === 'form') {
      return h(
        Box,
        { flexDirection: 'column', width: layout.contentColumns },
        h(
          Line,
          { tone: 'sectionTitle', width: layout.contentColumns, bold: true },
          overlay.title,
        ),
        ...overlay.fields.map((field, index) =>
          h(TextField, {
            key: `${field.label}:${String(index)}`,
            label: field.label,
            value: field.value,
            focused: overlay.cursor === index,
            hint: overlay.cursor === index ? field.hint : '',
            width: layout.contentColumns,
          }),
        ),
        h(
          Line,
          {
            tone: overlay.error === null ? 'muted' : 'danger',
            width: layout.contentColumns,
          },
          overlay.error ??
            (overlay.busy
              ? '提交中…'
              : 'Tab 切换 · Enter 下一步 / 在最后一项提交 · Esc 取消'),
        ),
      );
    }
    const matches = registry.search(overlay.query, route);
    return h(Palette, {
      query: overlay.query,
      matches: matches.map((view, index) => ({ ...view, focused: index === overlay.cursor })),
      width: layout.contentColumns,
      height: Math.max(5, layout.regions.content),
    });
  })();

  // A dialog on an integrated page stays inside the same shell: dropping back
  // to the English modal chrome made the whole screen change language the
  // moment a text field opened, and the approved nav disappeared with it.
  const dailyRoute =
    route === 'overview' ||
    route === 'proxies' ||
    route === 'profiles' ||
    route === 'connections' ||
    route === 'logs' ||
    route === 'activity' ||
    route === 'system';
  const dailyTitle =
    route === 'overview'
      ? L.pages.overview
      : route === 'proxies'
        ? L.pages.proxies
        : route === 'connections'
          ? L.pages.connections
            : route === 'logs'
            ? L.pages.logs
            : route === 'activity'
              ? L.pages.activity
              : route === 'system'
                ? L.pages.system
                : L.pages.profiles;
  const modalShell =
    overlayBody === null
      ? null
      : dailyRoute
        ? h(
            DailyScreen,
            {
              layout,
              navigation: dailyNavigation(),
              activePage: route,
              focusedNavId: null,
              brandItems: [],
              title: dailyTitle,
              actions: dailyActions,
              focusedActionId: null,
              banner:
                offline !== null
                  ? { tone: 'danger' as const, text: `daemon offline: ${offline}` }
                  : null,
              feedback: screenFeedback,
            },
            overlayBody,
          )
        : shellNode(
            {
              layout,
              tokens,
              navigation: navigationItems(),
              activePage: route,
              focusedNavId: null,
              brand: h(Line, { tone: 'brand', width: layout.contentColumns, bold: true }, 'ClashTui'),
              actions: buttons,
              focusedActionId: null,
              banner:
                offline !== null
                  ? { tone: 'danger' as const, text: `daemon offline: ${offline}` }
                  : null,
              feedback:
                feedback === null
                  ? null
                  : h(InlineFeedback, {
                      tone: feedback.tone,
                      text: feedback.text,
                      width: layout.contentColumns,
                    }),
            },
            overlayBody,
          );

  // The daily screens read tokens from context, exactly like the legacy pages
  // did through `PageScreen`. Without this provider they silently fell back to
  // the default palette: magenta brand and colour even under `NO_COLOR`.
  const body = layout.safety
    ? h(
        Box,
        { flexDirection: 'column', width: size.columns, height: size.rows, overflow: 'hidden' },
        h(
          Line,
          { tone: 'warning', width: size.columns },
          `Terminal too small (${String(size.columns)}×${String(size.rows)})`,
        ),
        h(Line, { tone: 'text', width: size.columns }, 'Resize to 60×18 or larger'),
        h(Line, { tone: 'muted', width: size.columns }, 'No action was submitted; q quits'),
      )
    : (modalShell ?? pageBody);
  return h(TokenProvider, { tokens }, body);
}

void GlobalBanner;
void NavigationRail;
void NavigationSelector;
void TopNavigation;
void InlineFeedback;
void ButtonGroup;
