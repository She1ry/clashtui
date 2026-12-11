/**
 * Library entry point.
 *
 * The CLI and the TUI are both front ends over the shared application services
 * that later migration tasks add here. The command model, parser and renderer
 * are exported so the parity tests can drive them directly.
 */

export { EXIT_FAILURE, EXIT_SUCCESS, EXIT_USAGE } from './exit.js';
export {
  FULL_VERSION,
  PKG_NAME,
  PKG_REPOSITORY,
  PKG_VERSION,
} from './version.js';
export { renderHelp, renderSmartUsage, renderUsage } from './cli/help.js';
export {
  HELP_SUBCOMMAND_ABOUT,
  ROOT_COMMAND,
  commandHasLongHelp,
  optionLabel,
  optionLeft,
} from './cli/model.js';
export type {
  CommandSpec,
  OptionSpec,
  PositionalSpec,
  PossibleValue,
} from './cli/model.js';
export {
  UsageError,
  leafLevel,
  parse,
  topLevel,
} from './cli/parse.js';export type {
  Invocation,
  OptionValue,
  ParseOutcome,
  ParsedLevel,
} from './cli/parse.js';
export { run, versionLine } from './cli/run.js';
export type { CliIo } from './cli/run.js';

export * from './config/paths.js';
export * from './config/atomic.js';
export * from './config/lock.js';
export * from './config/json.js';
export * from './config/ids.js';
export * from './config/instance.js';
export * from './config/process.js';
export * from './config/publish-lock.js';
export * from './config/profile.js';
export * from './config/state-v2.js';
export * from './config/user-config.js';
export * from './extensions/deploy.js';
export * from './extensions/mixin.js';
export * from './extensions/runtime.js';
export * from './extensions/script.js';
export * from './extensions/settings.js';
export * from './extensions/snapshot.js';
export * from './extensions/strict.js';
export * from './extensions/validate.js';
export * from './controller/client.js';
export * from './controller/http.js';
export * from './controller/basic-info.js';
export * from './controller/subscription.js';
export * from './controller/websocket.js';
export * from './radar/index.js';
export * from './cli/completion/index.js';
export * from './tui/terminal.js';
export {
  builtInTheme,
  defaultSectionTheme,
  loadOptionalTheme,
  loadTheme,
  parseTheme,
} from './tui/theme.js';
export type { InkStyle, SectionTheme, TuiTheme } from './tui/theme.js';
export { COMPLETION_TREE, flattenTree } from './cli/completion/tree.js';
export * from './operations/index.js';
export * from './application/mihomo-apply.js';
export * from './application/generation.js';
export * from './application/state-commit.js';
export * from './application/profiles.js';
export * from './application/user-config-migration.js';
export * from './application/user-config-reconciliation.js';
export * from './application/user-config-runtime.js';
export * from './application/conventional-script-watcher.js';
export * from './application/overrides.js';
export * from './application/script-actions.js';
export * from './application/settings.js';
export * from './application/schedule.js';
export * from './application/transport.js';
export * from './application/refresh.js';
export * from './application/latency.js';
export * from './application/node-selection.js';
export * from './application/exit-ip.js';
export * from './application/doctor.js';
export * from './service/units.js';
export * from './service/background.js';
export * from './service/foreground.js';
export * from './core/release.js';
export * from './core/releases.js';
export * from './core/command.js';
export * from './core/maintenance.js';
export * from './setup/setup.js';
export * from './setup/preflight.js';
export * from './setup/coordinator.js';
export * from './setup/production.js';
export * from './setup/wizard.js';
export * from './daemon/application.js';
export * from './daemon/app-router.js';
export * from './tui/ui.js';
export * from './tui/ipc-view-model.js';
export * from './tui/shell.js';
export * from './tui/layout.js';
export * from './tui/clipboard.js';
export * from './tui/focus.js';
export * from './tui/design/tokens.js';
export { decideRisk, runsImmediately } from './tui/design/risk.js';
export type { RiskAction, RiskContext, RiskDecision } from './tui/design/risk.js';
export {
  AppFrame,
  CardGrid,
  Clip,
  DataRow,
  EmptyState,
  Line,
  Metric,
  MiniChart,
  NavigationRail,
  NavigationSelector,
  SectionCard,
  SplitPane,
  StatusBadge,
  StatusStrip,
  Table,
  TopNavigation,
  ViewportGrid,
  ViewportList as DesignViewportList,
  WORDMARK,
  Wordmark,
  boundedSlice,
} from './tui/design/primitives.js';
export type {
  BoundedWindow,
  NavigationItem,
  TableColumn,
  Tone,
} from './tui/design/primitives.js';
export {
  Button,
  ButtonGroup,
  CommandPalette as DesignCommandPalette,
  ConfirmDialog,
  DetailsDialog,
  FormActions,
  GlobalBanner,
  InlineFeedback,
  ProgressBadge,
  SelectField,
  TextField,
  ToggleField,
  stateMarkers,
} from './tui/design/controls.js';
export type { ActionItem } from './tui/design/controls.js';
export {
  OverviewScreen,
  expiresValue,
  quotaValue,
} from './tui/design/pages/overview.js';
export type { OverviewModel, OverviewProps } from './tui/design/pages/overview.js';
export { ProxiesScreen } from './tui/design/pages/proxies.js';
export type {
  ProxiesModel,
  ProxiesProps,
  ProxyNodeView,
  NodeStatus,
} from './tui/design/pages/proxies.js';
export { ProfilesScreen } from './tui/design/pages/profiles.js';
export type {
  ActivationEffect,
  ProfileDetailModel,
  ProfileDraft,
  ProfileRow,
  ProfileState,
  ProfilesModel,
  ProfilesProps,
} from './tui/design/pages/profiles.js';
export {
  PageScreen,
  actionWidth,
  fillBudget,
  fitActions,
  formatBytes,
  formatRate,
  relativeMinutes,
  shortDate,
  shortTime,
  yesNo,
} from './tui/design/pages/shared.js';
export type { Field, ScreenBanner, ScreenProps } from './tui/design/pages/shared.js';
export * from './tui/v2/workflows.js';
export * from './tui/v2/actions.js';
export * from './tui/v2/components.js';
export * from './tui/v2/view-state.js';
export { V2App, SHORTCUT_HINT, VIEW_KEYS, runV2Tui } from './tui/v2/run.js';
export { ProductionApp } from './tui/app/app.js';
export type { ProductionAppProps } from './tui/app/app.js';
export { runAppTui } from './tui/app/run.js';
export type { AppTuiOptions } from './tui/app/run.js';
export { PAGE_TABLE, PAGE_BY_NUMBER, navigationItems, pageLabel } from './tui/app/pages.js';
export type { PageId, PageSpec } from './tui/app/pages.js';
export { Chrome, statusStrip } from './tui/design/pages/chrome.js';
export type { ChromeProps } from './tui/design/pages/chrome.js';
export { ConnectionsScreen } from './tui/design/pages/connections.js';
export type {
  ConnectionDetail,
  ConnectionRowView,
  ConnectionsModel,
} from './tui/design/pages/connections.js';
export { LogsScreen } from './tui/design/pages/logs.js';
export type { LogLineView, LogsModel } from './tui/design/pages/logs.js';
export { ActivityScreen, isCancellable, matchesFilter } from './tui/design/pages/activity.js';
export type {
  ActivityFilter,
  ActivityModel,
  OperationRowView,
} from './tui/design/pages/activity.js';
export { SystemScreen } from './tui/design/pages/system.js';
export type { DoctorCheckView, SystemModel } from './tui/design/pages/system.js';
export {
  activityModel,
  connectionsModel,
  doctorChecks,
  logsModel,
  systemModel,
  connectionsRows,
  operationRows,
  overviewModel,
  planView,
  profileDetailView,
  profileRows,
  profilesModel,
  proxiesModel,
  readStatus,
  statusIssues,
} from './tui/app/models.js';
export type {
  ActivityPageModel,
  ConnectionPageModel,
  ExitRecord,
  PlanView,
  ProfileDetailView,
  ProfileQuota,
  StatusProfile,
  StatusRead,
} from './tui/app/models.js';
export { ProxiesVisitController } from './tui/app/visits.js';
export type { ProxiesVisitDeps, RoundIdentity, RoundMeasurement, RoundState } from './tui/app/visits.js';
export type { V2AppProps, V2TuiOptions } from './tui/v2/run.js';
export * from './application/activation.js';
export * from './application/journal.js';
export * from './application/publish.js';
export * from './application/recovery.js';
export * from './application/runtime.js';
export * from './ipc/protocol.js';
export * from './ipc/client.js';
export * from './daemon/operations-runner.js';
export * from './daemon/observations.js';
export * from './daemon/traffic.js';
export * from './daemon/server.js';
export * from './daemon/assembly.js';
export * from './daemon/log-buffer.js';

// ---------------------------------------------------------------- daily UI

// The Chinese high-density dashboard (`optimize-tui-daily-experience`). It is
// deliberately separate from the approved English pages: the preview suites,
// goldens and production entry stay untouched until the user approves these
// frames.
export {
  EXIT_FRESH_CAPABILITY,
  exitCheckPath,
  exitFreshQuery,
  exitFreshSupport,
} from './tui/exit-check.js';
export type { ExitFreshSupport } from './tui/exit-check.js';
export { DAILY_STYLES, presetStyles } from './tui/design/tokens.js';
export type { TokenPreset } from './tui/design/tokens.js';
export {
  DailyScreen,
  MoreMenu,
  fitDailyActions,
} from './tui/design/daily/frame.js';
export type {
  DailyBanner,
  DailyFeedback,
  DailyPageBase,
  DailyScreenProps,
} from './tui/design/daily/frame.js';
export {
  dailyNavigation,
  dailyActions,
} from './tui/design/daily/navigation.js';
export type { DailyAction } from './tui/design/daily/navigation.js';
export {
  ActivityRow,
  BlockPager,
  CardTitle,
  DailyBrand,
  DailyCard,
  FieldRow,
  GroupRow,
  HintRow,
  IssueRow,
  MoreButton,
  NodeHeader,
  NodeRow,
  PageHeader,
  Plain,
  UsageBar,
  WindowHint,
} from './tui/design/daily/primitives.js';
export {
  ABSENT,
  L,
  activityStateText,
  activityStateTone,
  bytes,
  clock,
  coreText,
  coreTone,
  daemonText,
  daemonTone,
  day,
  daysUntil,
  effectText,
  effectTone,
  expires,
  modeText,
  nodeStatusText,
  nodeStatusTone,
  profileStateText,
  profileStateTone,
  quota,
  quotaRatio,
  rate,
  tunText,
  actionLabel,
} from './tui/design/daily/labels.js';
export {
  DailyOverviewScreen,
  overviewBodyRows,
} from './tui/design/daily/overview.js';
export {
  DailyConnectionsScreen,
  chainLines,
} from './tui/design/daily/connections.js';
export { DailyLogsScreen, logWindow } from './tui/design/daily/logs.js';
export { DailyActivityScreen, filterText } from './tui/design/daily/activity.js';
export type {
  DailyActivityModel,
  DailyActivityProps,
  DailyOperationRow,
} from './tui/design/daily/activity.js';
export { DailySystemScreen } from './tui/design/daily/system.js';
export type { DailySystemModel, DailySystemProps } from './tui/design/daily/system.js';
export type { DailyLogRow, DailyLogsModel, DailyLogsProps } from './tui/design/daily/logs.js';
export type {
  DailyConnectionRow,
  DailyConnectionsModel,
  DailyConnectionsProps,
} from './tui/design/daily/connections.js';
export type {
  DailyEgressView,
  DailyOverviewIssue,
  DailyOverviewModel,
  DailyOverviewProps,
} from './tui/design/daily/overview.js';
export { DailyProxiesScreen } from './tui/design/daily/proxies.js';
export type {
  DailyProxiesModel,
  DailyProxiesProps,
  DailyProxyNode,
} from './tui/design/daily/proxies.js';
export { DailyProfilesScreen } from './tui/design/daily/profiles.js';
export type {
  DailyProfileDetail,
  DailyProfileRow,
  DailyProfilesModel,
  DailyProfilesProps,
} from './tui/design/daily/profiles.js';
