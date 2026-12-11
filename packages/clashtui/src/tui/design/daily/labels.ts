/**
 * Chinese product vocabulary and the formatters behind it
 * (`optimize-tui-daily-experience`, task 1.1).
 *
 * The dictionary exists so pages never compose a status sentence inline: a
 * state that is *unavailable*, *not reported*, *still measuring* or *stale* is
 * a different sentence here, because printing one word for all four is how a
 * missing measurement starts reading like a zero. Action ids, IPC field names
 * and CLI output stay English -- only what a person reads is translated, and
 * standard units (`Mbit/s`, `GiB`, `ms`, `TUN`, `Rule`) keep their names.
 */

import type { TokenName } from '../tokens.js';

export const L = {
  product: 'ClashTui',
  productSuffix: '日常控制台',

  pages: {
    overview: '总览',
    proxies: '节点',
    profiles: '配置',
    connections: '连接',
    logs: '日志',
    activity: '活动',
    system: '系统',
  },

  daemon: '后台',
  core: '内核',
  mode: '模式',
  tun: 'TUN',
  ports: '端口',
  pending: '待处理',
  version: '版本',

  download: '下载',
  upload: '上传',
  connectionsCount: '连接',
  sample: '样本',

  egress: '出口',
  ip: 'IP',
  region: '地区',
  source: '来源',
  checked: '检测',
  status: '状态',

  group: '分组',
  node: '节点',
  latency: '延迟',
  testedAt: '测速',

  profile: '机场',
  sourceKind: '来源',
  used: '已用',
  quotaBar: '占比',
  expires: '到期',
  refresh: '刷新',
  nextRefresh: '下次',

  issues: '提醒',
  activity: '最近活动',
  block: '区块',
  more: '更多',

  online: '在线',
  offline: '离线',
  recovering: '恢复中',
  running: '运行中',
  stopped: '已停止',
  enabled: '开启',
  disabled: '关闭',
  applied: '运行中',
  saved: '已保存',
  savedPendingStart: '待下次启动',
  unconfirmed: '待确认',
  notEnabled: '未启用',
  manual: '手动选择',
  automatic: '自动选择',
  direct: '直连',
  success: '成功',
  failed: '失败',
  testing: '测速中',
  ok: '正常',
  timeout: '超时',
  error: '错误',
  untested: '未测速',
  stale: '旧数据',
  staleResults: '结果已过期',
  effective: '有效',
  current: '当前',
  inProgress: '进行中',
  cancelled: '已取消',
  noIssues: '无阻塞问题',
  unreachable: '不可达',
  search: '搜索',
  sort: '排序',
  filter: '过滤',
  groups: '策略组',
  nodes: '节点列表',
  select: '选择',
  use: '使用此配置',
  addSubscription: '添加订阅',
  editPlan: '编辑计划',
  testGroup: '组测速',
  checkExit: '检测出口',
  openProxies: '打开节点',
  refreshProfile: '刷新配置',
  switchProfile: '切换配置',
  details: '详情',
  back: '返回列表',
  draft: '草稿',
  savedTag: '已保存',
  unsaved: '未保存',
  invalid: '无效',
  override: '覆写',
  none: '无',
  notConfigured: '未配置',

  // Connections (task 4.1)
  target: '目标',
  rule: '规则',
  chain: '链路',
  cumulative: '累计',
  downTotal: '下行',
  upTotal: '上行',
  id: 'ID',
  connectionsList: '连接列表',
  connectionDetail: '连接详情',
  totalConnections: '连接数',
  lastRefresh: '刷新',
  noConnections: '暂无连接',
  noSelection: '没有选中项',
  loading: '加载中',

  // Logs (task 4.4)
  time: '时间',
  level: '级别',
  content: '内容',
  following: '跟随中',
  pausedLogs: '已暂停',

  // Activity (task 4.5) and system (task 4.6)
  kind: '类型',
  stateLabel: '状态',
  started: '开始',
  updated: '更新',
  elapsed: '耗时',
  stage: '阶段',
  filterLabel: '过滤',
  result: '结果',
  operationId: 'ID',
  operationDetail: '操作详情',
  noOperations: '暂无任务记录',
  coreSection: '核心',
  maintenanceSection: '维护',
  diagnosticsSection: '诊断',
  service: '服务',
  revision: '修订',
  disk: '磁盘',
  exitIp: '出口',
  available: '正常',
  degraded: '需关注',
  doctorOk: '通过',
  doctorWarn: '警告',
  doctorFail: '失败',
} as const;

/** Four different sentences a naive UI would collapse into `unknown`. */
export const ABSENT = {
  unavailable: '不可得',
  notReported: '未上报',
  measuring: '测量中',
  never: '从未',
  unknown: '未知',
} as const;

const UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB'] as const;

/** Bytes → `30.0 GiB`; the unit is a standard name, not a translated word. */
export function bytes(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return ABSENT.notReported;
  let size = Math.max(0, value);
  let unit = 0;
  while (size >= 1024 && unit < UNITS.length - 1) {
    size /= 1024;
    unit += 1;
  }
  const digits = size >= 100 || unit === 0 ? 0 : 1;
  return `${size.toFixed(digits)} ${UNITS[unit] as string}`;
}

/** Milliseconds → `4.2 s` / `850 ms`; the unit is a standard name. */
export function durationText(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return ABSENT.notReported;
  const value = Math.max(0, ms);
  if (value < 1000) return `${String(Math.round(value))} ms`;
  if (value < 60_000) return `${(value / 1000).toFixed(1)} s`;
  // Minutes fit an eight-cell column as `2m30s`; `2 分 30 秒` does not, and a
  // clipped duration reads as a different duration.
  const minutes = Math.floor(value / 60_000);
  const seconds = Math.round((value % 60_000) / 1000);
  return `${String(minutes)}m${String(seconds).padStart(2, '0')}s`;
}

/** Bits per second → `10.0 Mbit/s`. */
export function rate(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return ABSENT.notReported;
  const bits = Math.max(0, value) * 8;
  const units = ['bit/s', 'Kbit/s', 'Mbit/s', 'Gbit/s'] as const;
  let size = bits;
  let unit = 0;
  while (size >= 1000 && unit < units.length - 1) {
    size /= 1000;
    unit += 1;
  }
  return `${size < 10 ? size.toFixed(1) : size.toFixed(0)} ${units[unit] as string}`;
}

/** `2026-11-30T11:58:04.000Z` → `11:58:04Z`, stable and locale-free. */
export function clock(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return ABSENT.never;
  const match = /T(\d{2}:\d{2}(?::\d{2})?)/.exec(value);
  return match === null ? value : `${match[1] as string}Z`;
}

/** `2026-12-31T00:00:00.000Z` → `2026-12-31`; expiry is day-granular. */
export function day(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return ABSENT.notReported;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value);
  return match === null ? value : (match[1] as string);
}

/** Whole days from `now` to `at`; `null` when either side is not a date. */
export function daysUntil(at: string | null | undefined, now: string): number | null {
  if (at === null || at === undefined || at === '') return null;
  const target = Date.parse(at);
  const from = Date.parse(now);
  if (!Number.isFinite(target) || !Number.isFinite(from)) return null;
  return Math.floor((target - from) / 86_400_000);
}

/** An expiry with its distance, e.g. `2026-12-31 (31 天后)`. */
export function expires(value: string | null | undefined, now: string): string {
  if (value === null || value === undefined || value === '') return ABSENT.notReported;
  const days = daysUntil(value, now);
  const date = day(value);
  if (days === null) return date;
  if (days < 0) return `${date} (已过期 ${String(-days)} 天)`;
  return `${date} (${String(days)} 天后)`;
}

/** `30.0 GiB / 100 GiB`, `30.0 GiB 已用`, or why it is not a number. */
export function quota(
  usedBytes: number | null,
  totalBytes: number | null,
  sourceKind: 'url' | 'file' | null,
): string {
  if (sourceKind === 'file') return '不适用 (本地文件)';
  if (usedBytes === null && totalBytes === null) return ABSENT.notReported;
  if (totalBytes === null) return `${bytes(usedBytes)} 已用`;
  return `${bytes(usedBytes)} / ${bytes(totalBytes)}`;
}

/** 0..1 used share, or `null` when the total is not a positive number. */
export function quotaRatio(usedBytes: number | null, totalBytes: number | null): number | null {
  if (usedBytes === null || totalBytes === null) return null;
  if (!Number.isFinite(usedBytes) || !Number.isFinite(totalBytes) || totalBytes <= 0) return null;
  return Math.min(1, Math.max(0, usedBytes / totalBytes));
}

export function daemonText(status: 'online' | 'offline' | 'recovering'): string {
  return status === 'online' ? L.online : status === 'offline' ? L.offline : L.recovering;
}

export function daemonTone(status: 'online' | 'offline' | 'recovering'): TokenName {
  return status === 'online' ? 'success' : status === 'offline' ? 'danger' : 'warning';
}

export function coreText(state: 'running' | 'stopped' | 'recovering' | 'unknown'): string {
  return state === 'running'
    ? L.running
    : state === 'stopped'
      ? L.stopped
      : state === 'recovering'
        ? L.recovering
        : ABSENT.unknown;
}

export function coreTone(state: 'running' | 'stopped' | 'recovering' | 'unknown'): TokenName {
  return state === 'running' ? 'success' : state === 'stopped' ? 'danger' : 'warning';
}

export function modeText(mode: 'rule' | 'global' | 'direct' | 'unknown'): string {
  return mode === 'rule'
    ? 'Rule 规则'
    : mode === 'global'
      ? 'Global 全局'
      : mode === 'direct'
        ? 'Direct 直连'
        : ABSENT.unknown;
}

/** `null` means the plan did not report TUN; it is not "disabled". */
export function tunText(tun: { readonly enabled: boolean | null; readonly stack: string | null }): string {
  if (tun.enabled === null) return ABSENT.notReported;
  const state = tun.enabled ? L.enabled : L.disabled;
  return tun.stack === null ? state : `${state} (${tun.stack})`;
}

/** The kind label a group row shows; `Selector` is a manual choice, not a test. */
export function groupKindText(type: string): string {
  switch (type) {
    case 'Selector':
      return L.manual;
    case 'URLTest':
      return L.automatic;
    case 'Fallback':
      return 'Fallback';
    case 'Direct':
      return L.direct;
    default:
      return ABSENT.unknown;
  }
}

export function nodeStatusText(status: 'ok' | 'timeout' | 'error' | 'testing' | 'untested' | 'disabled'): string {
  switch (status) {
    case 'ok':
      return L.ok;
    case 'timeout':
      return L.timeout;
    case 'error':
      return L.error;
    case 'testing':
      return L.testing;
    case 'untested':
      return L.untested;
    case 'disabled':
      return L.disabled;
  }
}

export function nodeStatusTone(
  status: 'ok' | 'timeout' | 'error' | 'testing' | 'untested' | 'disabled',
): TokenName {
  switch (status) {
    case 'ok':
      return 'success';
    case 'timeout':
      return 'warning';
    case 'error':
      return 'danger';
    case 'testing':
      return 'warning';
    case 'untested':
      return 'muted';
    case 'disabled':
      return 'disabled';
  }
}

export function profileStateText(
  state: 'applied' | 'unconfirmed' | 'saved_pending_start' | 'saved' | 'default',
): string {
  switch (state) {
    case 'applied':
      return L.applied;
    case 'unconfirmed':
      return L.unconfirmed;
    case 'saved_pending_start':
      return L.savedPendingStart;
    case 'saved':
      return L.saved;
    case 'default':
      return L.notEnabled;
  }
}

export function profileStateTone(
  state: 'applied' | 'unconfirmed' | 'saved_pending_start' | 'saved' | 'default',
): TokenName {
  switch (state) {
    case 'applied':
      return 'active';
    case 'unconfirmed':
      return 'warning';
    case 'saved_pending_start':
      return 'warning';
    case 'saved':
      return 'text';
    case 'default':
      return 'muted';
  }
}

export function effectText(effect: 'reload' | 'restart' | 'pending_start' | 'blocked' | 'unknown'): string {
  switch (effect) {
    case 'reload':
      return '重载配置';
    case 'restart':
      return '需要重启内核';
    case 'pending_start':
      return '下次启动生效';
    case 'blocked':
      return '不可执行';
    case 'unknown':
      return ABSENT.unknown;
  }
}

export function effectTone(effect: 'reload' | 'restart' | 'pending_start' | 'blocked' | 'unknown'): TokenName {
  switch (effect) {
    case 'reload':
      return 'text';
    case 'restart':
      return 'warning';
    case 'pending_start':
      return 'warning';
    case 'blocked':
      return 'danger';
    case 'unknown':
      return 'muted';
  }
}

/** Activity kinds keep their IPC verb; the state gets the Chinese word. */
export function activityStateText(state: 'succeeded' | 'failed' | 'running' | 'cancelled'): string {
  switch (state) {
    case 'succeeded':
      return L.success;
    case 'failed':
      return L.failed;
    case 'running':
      return L.inProgress;
    case 'cancelled':
      return L.cancelled;
  }
}

export function activityStateTone(state: 'succeeded' | 'failed' | 'running' | 'cancelled'): TokenName {
  switch (state) {
    case 'succeeded':
      return 'success';
    case 'failed':
      return 'danger';
    case 'running':
      return 'warning';
    case 'cancelled':
      return 'muted';
  }
}

/** The label an action shows: Chinese where a translated word exists. */
export function actionLabel(id: string, fallback: string): string {
  const table: Record<string, string> = {
    'overview.check-exit': L.checkExit,
    'overview.open-proxies': L.openProxies,
    'overview.refresh': L.refreshProfile,
    'overview.switch': L.switchProfile,
    'proxies.test-group': L.testGroup,
    'proxies.select-node': L.select,
    'proxies.search': L.search,
    'proxies.sort': L.sort,
    'profile.use': L.use,
    'profile.add-subscription': L.addSubscription,
    'profile.refresh': L.refreshProfile,
    'profile.edit-schedule': L.editPlan,
    'profile.schedule.edit': L.editPlan,
    'profile.save': '保存计划',
    'profile.override.import': '导入脚本',
    'profile.override.bind': '绑定资产',
    'profile.override.disable': '停用覆写',
    'profile.override.preview': '预览覆写',
    'profile.override.follow': '跟随源文件',
    'profile.remove': '删除配置',
    'connections.detail': L.details,
    'connections.filter': L.filter,
    'connections.close': '关闭连接',
    'connections.close-all': '关闭全部',
    'activity.filter': L.filter,
    'activity.detail': L.details,
    'activity.cancel': '取消任务',
    'activity.next-page': '更早记录',
    'activity.prev-page': '较新记录',
    'logs.filter': L.filter,
    'logs.pause': '暂停 / 跟随',
    'logs.clear': '清空视图',
    'logs.level': '日志级别',
    'system.mode': '切换模式',
    'system.save': '保存设置',
    'system.restart': '重启内核',
    'system.stop': '停止内核',
    'system.update': '更新内核',
    'system.rollback': '回滚内核',
    'connections.help': '帮助',
    'logs.help': '帮助',
    'activity.help': '帮助',
    'system.help': '帮助',
    'proxies.filter': L.filter,
    'proxies.next-group': '下一个组',
    'global.refresh': '刷新',
    'global.help': '帮助',
    'global.commands': '命令搜索',
    'global.quit': '退出',
    'profile.details': L.details,
    'profile.back': L.back,
    'profile.help': '帮助',
    'overview.details': '出口详情',
    'overview.help': '帮助',
    'proxies.details': '节点详情',
    'proxies.help': '帮助',
  };
  return table[id] ?? fallback;
}
