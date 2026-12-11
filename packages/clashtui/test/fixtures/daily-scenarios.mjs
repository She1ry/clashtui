/**
 * Fixed-data scenarios for the Chinese daily dashboard
 * (`optimize-tui-daily-experience`, tasks 1.1–1.4).
 *
 * One place builds every preview/golden frame, so the golden test, the PTY
 * preview pipeline and the review document cannot disagree about what was
 * rendered. Nothing here touches a backend: a scenario is a view model plus the
 * action descriptors projected from the daily registry.
 *
 * The data is Chinese on purpose — names carry中日韩 characters, one carries an
 * emoji and one is longer than any column — because that is what the width
 * accounting has to survive. The proxies group holds 40 nodes so the bounded
 * window (`↑ N` / `↓ N`) is visible instead of theoretical.
 */

import * as React from 'react';

import {
  DailyActivityScreen,
  DailyConnectionsScreen,
  DailyLogsScreen,
  DailyOverviewScreen,
  DailyProfilesScreen,
  DailyProxiesScreen,
  DailySystemScreen,
  TokenProvider,
  dailyActions,
  dailyNavigation,
  frameLayout,
  resolveTokens,
} from '../../dist/index.js';
import { FIXED_NOW } from './tui-fixture.mjs';

const h = React.createElement;

export const DAILY_SIZES = [
  { name: '120x36', columns: 120, rows: 36 },
  { name: '80x24', columns: 80, rows: 24 },
  { name: '60x18', columns: 60, rows: 18 },
];

export const DAILY_BASELINE_PAGES = [
  'overview',
  'proxies',
  'profiles',
  'connections',
  'logs',
  'activity',
  'system',
];

export const DAILY_NAVIGATION = dailyNavigation();

const SCREENS = {
  overview: DailyOverviewScreen,
  proxies: DailyProxiesScreen,
  profiles: DailyProfilesScreen,
  connections: DailyConnectionsScreen,
  logs: DailyLogsScreen,
  activity: DailyActivityScreen,
  system: DailySystemScreen,
};

// ------------------------------------------------------------------- data

const NODE_NAMES = [
  'US 洛杉矶 01 · 三网优化',
  'US 洛杉矶 02',
  'JP 东京 01 · IPLC 专线',
  'JP 东京 02 · 大带宽',
  'HK 香港 01 · BGP 中转',
  'HK 香港 02',
  'SG 新加坡 01',
  'SG 新加坡 02 · 流媒体',
  'TW 台北 01',
  'KR 首尔 01',
  'UK 伦敦 01 · 原生 IP',
  'DE 法兰克福 01 · 家宽',
  'DE 法兰克福 02 · 一个很长很长用于测试截断的节点名称',
  'NL 阿姆斯特丹 01',
  'FR 巴黎 01',
  'CA 多伦多 01',
  'US 西雅图 01',
  'US 纽约 01 · CN2 GIA',
  'AU 悉尼 01',
  'BR 圣保罗 01',
  'IN 孟买 01',
  'AE 迪拜 01',
  'TR 伊斯坦布尔 01',
  'RU 莫斯科 01',
  'IT 米兰 01',
  'ES Madrid 01 · cafe\u0301 组合字符',
  'SE 斯德哥尔摩 01',
  'CH 苏黎世 01',
  'AT 维也纳 01',
  'PL 华沙 01',
  'MX 墨西哥城 01',
  'ZA 约翰内斯堡 01',
  'TH 曼谷 01',
  'VN 胡志明市 01',
  'MY 吉隆坡 01',
  'ID 雅加达 01',
  'PH 马尼拉 01',
  'NZ 奥克兰 01',
  'IE 都柏林 01',
  'AUTO 极速特别版 40',
];

/** Deterministic node statuses: a realistic mix, focused near the middle. */
function nodeStatus(index) {
  if (index % 11 === 3) return { status: 'timeout', delayMs: null };
  if (index % 13 === 5) return { status: 'error', delayMs: null };
  if (index % 17 === 7) return { status: 'testing', delayMs: null };
  if (index % 19 === 9) return { status: 'untested', delayMs: null };
  return { status: 'ok', delayMs: 32 + ((index * 37) % 260) };
}

export function dailyProxiesModel(overrides = {}) {
  const nodes = NODE_NAMES.map((name, index) => {
    const base = nodeStatus(index);
    return {
      key: `PROXY/${name}`,
      name,
      delayMs: base.delayMs,
      status: base.status,
      checkedAt: base.status === 'ok' ? '2026-11-30T11:59:58.000Z' : null,
      stale: false,
    };
  });
  return {
    group: {
      name: 'PROXY',
      type: 'Selector',
      currentKey: 'PROXY/US 洛杉矶 01 · 三网优化',
      currentName: 'US 洛杉矶 01 · 三网优化',
      manual: true,
      nodeCount: nodes.length,
    },
    groups: [
      { name: 'PROXY', kind: '手动选择', count: 40, current: true, focused: true },
      { name: 'AUTO', kind: '自动选择', count: 12, current: false, focused: false },
      { name: 'DIRECT', kind: '直连', count: 1, current: false, focused: false },
    ],
    nodes,
    focusedNodeKey: 'PROXY/JP 东京 01 · IPLC 专线',
    testedAt: '2026-11-30T11:59:58.000Z',
    stale: false,
    error: null,
    round: { state: 'done', scope: 'PROXY', elapsedMs: 4200 },
    capability: { canTest: true, reason: null },
    controls: { filter: '', sort: 'delay' },
    loading: false,
    ...overrides,
  };
}

export function dailyProfilesModel(overrides = {}) {
  const profiles = [
    { profileId: 'prof_a', name: '环球加速机场', sourceKind: 'url', state: 'applied' },
    { profileId: 'prof_b', name: '备用机房', sourceKind: 'url', state: 'saved' },
    { profileId: 'prof_c', name: '本地脚本', sourceKind: 'file', state: 'saved_pending_start' },
    { profileId: 'prof_d', name: '实验线路', sourceKind: 'url', state: 'default' },
  ];
  return {
    now: FIXED_NOW,
    profiles,
    focusedProfileId: 'prof_b',
    detail: {
      profileId: 'prof_b',
      name: '备用机房',
      sourceKind: 'url',
      state: 'saved',
      quota: {
        usedBytes: 12_884_901_888,
        totalBytes: 214_748_364_800,
        expiresAt: '2027-03-31T00:00:00.000Z',
      },
      refresh: {
        lastAt: '2026-11-30T11:30:00.000Z',
        nextAt: '2026-11-30T17:30:00.000Z',
        ok: true,
      },
      overrideText: '2 个脚本 · 18 条规则 · merge',
      activation: {
        effect: 'restart',
        reasons: ['TUN 将启用', '混合端口 7890 → 7891', '计划已过期，需重新读取'],
        targetGenerationId: 'gen_b1',
        expectedRevision: 2,
        stale: true,
      },
      validation: { ok: true, message: null },
      generation: { id: 'gen_b1', createdAt: '2026-11-30T11:30:00.000Z' },
    },
    schedule: {
      intervalSeconds: 21600,
      nextDueAt: '2026-11-30T17:58:04.000Z',
    },
    draft: { intervalSeconds: '21600', saved: true, valid: true, message: null },
    detailOpen: false,
    readError: null,
    loading: false,
    ...overrides,
  };
}

const ACTIVITY = [
  { kind: 'proxy.group.test', state: 'running', at: '2026-11-30T11:59:30.000Z' },
  { kind: 'profile.refresh', state: 'succeeded', at: '2026-11-30T11:58:04.000Z' },
  { kind: 'exit-ip.check', state: 'succeeded', at: '2026-11-30T11:57:12.000Z' },
  { kind: 'proxy.select', state: 'succeeded', at: '2026-11-30T11:52:00.000Z' },
  { kind: 'profile.use', state: 'failed', at: '2026-11-30T11:40:02.000Z' },
  { kind: 'override.sync', state: 'succeeded', at: '2026-11-30T11:30:00.000Z' },
  { kind: 'profile.refresh', state: 'succeeded', at: '2026-11-30T11:28:41.000Z' },
  { kind: 'proxy.group.test', state: 'succeeded', at: '2026-11-30T11:20:09.000Z' },
  { kind: 'core.restart', state: 'succeeded', at: '2026-11-30T10:58:00.000Z' },
  { kind: 'profile.refresh', state: 'cancelled', at: '2026-11-30T10:41:17.000Z' },
];

export function dailyOverviewModel(overrides = {}) {
  return {
    now: FIXED_NOW,
    profile: { name: '环球加速机场', sourceKind: 'url', state: 'applied' },
    daemon: { status: 'online', pendingOperations: 1 },
    core: { state: 'running', version: 'v1.19.29' },
    mode: 'rule',
    tun: { enabled: false, stack: null },
    ports: { mixed: 7890 },
    traffic: {
      uploadBps: 24_576,
      downloadBps: 1_310_720,
      connections: 12,
      measured: true,
      sampledAt: '2026-11-30T12:00:00.000Z',
      old: false,
    },
    quota: {
      usedBytes: 32_212_254_720,
      totalBytes: 107_374_182_400,
      expiresAt: '2026-12-31T00:00:00.000Z',
    },
    refresh: {
      lastAt: '2026-11-30T11:58:04.000Z',
      nextAt: '2026-11-30T17:58:04.000Z',
      ok: true,
    },
    proxy: {
      group: 'PROXY',
      node: 'US 洛杉矶 01 · 三网优化',
      delayMs: 42,
      testedAt: '2026-11-30T11:59:58.000Z',
      stale: false,
    },
    egress: {
      ip: '198.51.100.7',
      region: {
        country: '美国',
        city: '洛杉矶',
        source: 'ipinfo.io',
        approximate: true,
      },
      source: 'ipinfo.io',
      target: 'ipinfo.io',
      checkedAt: '2026-11-30T11:59:58.000Z',
      stale: false,
      sourcesDisagree: false,
      checking: false,
      unavailableReason: null,
    },
    issues: [
      { id: 'quota', tone: 'warning', text: '订阅将在 31 天后到期' },
      { id: 'pending', tone: 'warning', text: '1 项待处理操作：下次启动应用配置' },
      { id: 'exit', tone: 'success', text: '出口检测：本次启动已完成' },
    ],
    activity: ACTIVITY,
    loading: false,
    readError: null,
    ...overrides,
  };
}

// --------------------------------------------------------------- variants

function chrome(variant) {
  switch (variant) {
    case 'loading':
      return {
        banner: null,
        feedback: null,
      };
    case 'failed':
      return {
        banner: {
          tone: 'danger',
          text: '内核已停止：节点测速与配置切换不可用',
          actionHint: '7 系统',
        },
        feedback: { tone: 'danger', text: '上一次操作失败：后台无响应' },
      };
    case 'stale':
      return {
        banner: null,
        feedback: { tone: 'warning', text: '状态读取失败，显示上次成功快照' },
      };
    case 'disabled':
      return {
        banner: {
          tone: 'warning',
          text: '后台不支持强制新鲜检测：请升级后台',
        },
        feedback: { tone: 'warning', text: '退出检测未执行' },
      };
    default:
      return {
        banner: null,
        feedback: { tone: 'success', text: '配置已刷新' },
      };
  }
}

/** The four pages added in section 4 share their variant shapes. */
function sectionFour(page, variant) {
  const pages = ['connections', 'logs', 'activity', 'system'];
  if (!pages.includes(page)) return undefined;
  switch (variant) {
    case 'loading':
      return {
        connections: dailyConnectionsModel({ rows: [], total: 0, loading: true }),
        logs: dailyLogsModel({ rows: [], total: 0 }),
        activity: dailyActivityModel({ rows: [], total: null, loading: true }),
        system: dailySystemModel({ loading: true, doctor: [] }),
      }[page];
    case 'failed':
      return {
        connections: dailyConnectionsModel({
          stale: true,
          error: 'daemon connection closed',
          readError: '读取超时',
        }),
        logs: dailyLogsModel({
          readError: 'controller log stream timed out',
          streamError: 'controller log stream unavailable',
        }),
        activity: dailyActivityModel({ readError: 'daemon restarted', stale: true }),
        system: dailySystemModel({
          core: { state: 'stopped', version: null },
          problem: '内核已停止：节点测速与配置切换不可用',
        }),
      }[page];
    case 'stale':
      return {
        connections: dailyConnectionsModel({
          stale: true,
          error: 'daemon connection closed',
        }),
        logs: dailyLogsModel({ paused: true, following: false, offset: 6 }),
        activity: dailyActivityModel({ stale: true, readError: '读取超时' }),
        system: dailySystemModel({
          settings: { ...dailySystemModel().settings, pendingRestart: true },
        }),
      }[page];
    case 'disabled':
    case 'menu':
      return {
        connections: dailyConnectionsModel(),
        logs: dailyLogsModel({ paused: true, following: false }),
        activity: dailyActivityModel({ filter: 'failed', rows: dailyActivityModel().rows.slice(1) }),
        system: dailySystemModel(),
      }[page];
    default:
      return normalModelFor(page);
  }
}

function normalModelFor(page) {
  return {
    overview: dailyOverviewModel(),
    proxies: dailyProxiesModel(),
    profiles: dailyProfilesModel(),
    connections: dailyConnectionsModel(),
    logs: dailyLogsModel(),
    activity: dailyActivityModel(),
    system: dailySystemModel(),
  }[page];
}

function modelFor(page, variant) {
  if (variant === 'loading') {
    return {
      overview: dailyOverviewModel({
        loading: true,
        traffic: {
          ...dailyOverviewModel().traffic,
          uploadBps: null,
          downloadBps: null,
          sampledAt: null,
        },
        egress: {
          ...dailyOverviewModel().egress,
          ip: null,
          region: null,
          checkedAt: null,
          checking: true,
          source: null,
        },
      }),
      proxies: dailyProxiesModel({ loading: true, round: null }),
      profiles: dailyProfilesModel({ loading: true, detail: null }),
    }[page] ?? sectionFour(page, variant) ?? normalModelFor(page);
  }
  if (variant === 'failed') {
    return {
      overview: dailyOverviewModel({
        daemon: { status: 'offline', pendingOperations: 0 },
        core: { state: 'stopped', version: 'v1.19.29' },
        traffic: {
          ...dailyOverviewModel().traffic,
          measured: false,
          sampledAt: null,
        },
        proxy: {
          group: 'PROXY',
          node: null,
          delayMs: null,
          testedAt: null,
          stale: false,
        },
        egress: {
          ...dailyOverviewModel().egress,
          ip: null,
          region: null,
          checkedAt: null,
          source: null,
          unavailableReason: '代理不可达',
        },
        quota: null,
        refresh: null,
        issues: [
          { id: 'daemon', tone: 'danger', text: '后台离线：无法读取订阅额度' },
          { id: 'egress', tone: 'danger', text: '出口检测不可用：代理不可达' },
        ],
        readError: '读取失败',
      }),
      proxies: dailyProxiesModel({
        error: '后台离线',
        round: null,
        capability: { canTest: false, reason: '内核已停止' },
        nodes: dailyProxiesModel().nodes.map((node) => ({
          ...node,
          status: 'disabled',
          delayMs: null,
          checkedAt: null,
        })),
      }),
      profiles: dailyProfilesModel({
        readError: '后台离线',
        detail: {
          ...dailyProfilesModel().detail,
          activation: {
            effect: 'blocked',
            reasons: ['后台不支持 activation-plan', '需要后台 v0.4 或更新版本'],
            targetGenerationId: null,
            expectedRevision: 1,
            stale: false,
          },
          validation: { ok: false, message: '生成版本未验证' },
        },
      }),
    }[page] ?? sectionFour(page, variant) ?? normalModelFor(page);
  }
  if (variant === 'stale') {
    return {
      overview: dailyOverviewModel({
        traffic: { ...dailyOverviewModel().traffic, sampledAt: '2026-11-30T11:58:00.000Z' },
        egress: {
          ...dailyOverviewModel().egress,
          checkedAt: '2026-11-30T11:30:00.000Z',
          stale: true,
          sourcesDisagree: true,
        },
        proxy: { ...dailyOverviewModel().proxy, stale: true },
        readError: '读取超时',
        issues: [
          { id: 'quota', tone: 'warning', text: '订阅将在 31 天后到期' },
          { id: 'pending', tone: 'warning', text: '1 项待处理操作：下次启动应用配置' },
          { id: 'egress', tone: 'warning', text: '出口结果来自更早的检测' },
        ],
      }),
      proxies: dailyProxiesModel({
        stale: true,
        error: 'daemon connection closed',
        round: { state: 'done', scope: 'PROXY', elapsedMs: 4200 },
        nodes: dailyProxiesModel().nodes.map((node, index) =>
          index % 3 === 0 ? { ...node, stale: true } : node,
        ),
      }),
      profiles: dailyProfilesModel({
        readError: '读取超时；显示上次快照',
        profiles: dailyProfilesModel().profiles.map((row) =>
          row.profileId === 'prof_b' ? { ...row, state: 'saved_pending_start' } : row,
        ),
        detail: {
          ...dailyProfilesModel().detail,
          state: 'saved_pending_start',
          validation: { ok: false, message: '生成版本未验证' },
        },
      }),
    }[page] ?? sectionFour(page, variant) ?? normalModelFor(page);
  }
  if (variant === 'disabled' || variant === 'menu') {
    return {
      overview: dailyOverviewModel({
        egress: {
          ...dailyOverviewModel().egress,
          ip: null,
          region: null,
          checkedAt: null,
          source: null,
          unavailableReason: '后台不支持强制新鲜检测',
          stale: false,
        },
      }),
      proxies: dailyProxiesModel({
        capability: { canTest: false, reason: '策略组不可测' },
        round: null,
      }),
      profiles: dailyProfilesModel({
        detail: {
          ...dailyProfilesModel().detail,
          activation: {
            effect: 'blocked',
            reasons: ['后台未声明 activation-plan 能力', '请升级后台后重试'],
            targetGenerationId: null,
            expectedRevision: 1,
            stale: false,
          },
        },
      }),
    }[page] ?? sectionFour(page, variant) ?? normalModelFor(page);
  }
  return {
    overview: dailyOverviewModel(),
    proxies: dailyProxiesModel(),
    profiles: dailyProfilesModel(),
  }[page] ?? sectionFour(page, variant) ?? normalModelFor(page);
}

const FOCUSED = {
  overview: 'overview.check-exit',
  proxies: 'proxies.test-group',
  profiles: 'profile.use',
  connections: 'connections.detail',
  logs: 'logs.pause',
  activity: 'activity.detail',
  system: 'system.mode',
};

function disabledFor(page, variant) {
  if (variant !== 'failed' && variant !== 'disabled') return {};
  if (page === 'overview') {
    const reason = variant === 'disabled' ? '后台不支持' : '后台离线';
    return {
      'overview.check-exit': { enabled: false, disabledReason: reason },
      'overview.refresh': { enabled: false, disabledReason: reason },
      'overview.switch': {
        enabled: false,
        disabledReason: variant === 'disabled' ? '需要升级后台' : '内核已停止',
      },
    };
  }
  if (page === 'proxies') {
    return {
      'proxies.test-group': {
        enabled: false,
        disabledReason: variant === 'disabled' ? '策略组不可测' : '内核已停止',
      },
      'proxies.select-node': { enabled: false, disabledReason: '内核已停止' },
    };
  }
  if (page === 'connections') {
    const reason = variant === 'disabled' ? '后台不支持' : '后台离线';
    return {
      'connections.close': { enabled: false, disabledReason: reason },
      'connections.close-all': { enabled: false, disabledReason: reason },
    };
  }
  if (page === 'logs') {
    return {
      'logs.pause': { enabled: false, disabledReason: '日志流不可用' },
      'logs.filter': { enabled: false, disabledReason: '日志流不可用' },
    };
  }
  if (page === 'activity') {
    const reason = variant === 'disabled' ? '后台不支持' : '后台离线';
    return {
      'activity.cancel': { enabled: false, disabledReason: reason },
      'activity.next-page': { enabled: false, disabledReason: reason },
    };
  }
  if (page === 'system') {
    const reason = variant === 'disabled' ? '需要管理员权限' : '后台离线';
    return {
      'system.restart': { enabled: false, disabledReason: reason },
      'system.stop': { enabled: false, disabledReason: reason },
      'system.update': { enabled: false, disabledReason: reason },
      'system.rollback': { enabled: false, disabledReason: reason },
    };
  }
  return {
    'profile.use': { enabled: false, disabledReason: '后台需要升级' },
    'profile.add-subscription': {
      enabled: false,
      disabledReason: '后台离线',
    },
  };
}

const MORE_FOCUS = new Set(['disabled', 'menu']);

/**
 * Build the full element for one scenario. `nocolor` swaps the token set so the
 * same frame proves the fallback, and `menu` opens the focusable overflow menu.
 */
export function dailyScenarioElement(
  page,
  columns,
  rows,
  variant = 'normal',
  mutateModel,
  options = {},
) {
  const color = variant !== 'nocolor';
  const tokens = resolveTokens({
    env: color
      ? { TERM: 'xterm-256color', LANG: 'C.UTF-8' }
      : { NO_COLOR: '1', LANG: 'C.UTF-8' },
    isTty: true,
    preset: 'daily',
  });
  const shell = chrome(variant);
  const layout = frameLayout(columns, rows, {
    banner: shell.banner !== null,
    feedback: shell.feedback !== null,
  });
  const effective = variant === 'nocolor' ? 'normal' : variant;
  const model = modelFor(page, effective);
  if (typeof mutateModel === 'function') mutateModel(model);
  const actions = dailyActions(page, disabledFor(page, effective));
  const more = MORE_FOCUS.has(effective)
    ? {
        open: effective === 'menu',
        focus: 'button',
        focusedId: 'overview.details',
      }
    : null;
  const extra =
    page === 'profiles'
      ? {
          model: {
            ...model,
            // 60×18 shows the detail pane: it is the far side of the
            // list↔detail round trip the narrow tier uses.
            detailOpen: columns <= 60,
          },
        }
      : page === 'overview'
        ? {
            model,
            ...(options.blockIndex === undefined ? {} : { blockIndex: options.blockIndex }),
          }
        : { model };
  return {
    element: h(
      TokenProvider,
      { tokens },
      h(SCREENS[page], {
        layout,
        navigation: DAILY_NAVIGATION,
        activePage: page,
        focusedNavId: page,
        banner: shell.banner,
        actions,
        focusedActionId: more === null ? FOCUSED[page] : null,
        more,
        feedback: shell.feedback,
        ...extra,
      }),
    ),
    tokens,
    layout,
    model,
  };
}

/**
 * Nine baselines (three pages × three sizes) plus the representative states the
 * review needs: a startup check still running, a failed daemon, numbers from an
 * older snapshot, disabled actions with their reasons, the open `更多` menu and
 * one no-color frame.
 */
export function dailyScenarioMatrix() {
  const scenarios = [];
  for (const page of DAILY_BASELINE_PAGES) {
    for (const size of DAILY_SIZES) {
      scenarios.push({
        id: `daily-${page}-${size.name}-normal`,
        page,
        columns: size.columns,
        rows: size.rows,
        variant: 'normal',
      });
    }
  }
  const extra = [
    { page: 'overview', size: '120x36', variant: 'loading' },
    { page: 'overview', size: '120x36', variant: 'failed' },
    { page: 'overview', size: '120x36', variant: 'stale' },
    { page: 'overview', size: '120x36', variant: 'menu' },
    { page: 'overview', size: '120x36', variant: 'disabled' },
    { page: 'proxies', size: '120x36', variant: 'failed' },
    { page: 'proxies', size: '120x36', variant: 'stale' },
    { page: 'profiles', size: '120x36', variant: 'failed' },
    { page: 'profiles', size: '120x36', variant: 'disabled' },
    { page: 'overview', size: '80x24', variant: 'nocolor' },
    { page: 'proxies', size: '80x24', variant: 'nocolor' },
    { page: 'connections', size: '120x36', variant: 'failed' },
    { page: 'connections', size: '60x18', variant: 'stale' },
    { page: 'logs', size: '120x36', variant: 'stale' },
    { page: 'logs', size: '80x24', variant: 'nocolor' },
    { page: 'activity', size: '120x36', variant: 'failed' },
    { page: 'activity', size: '60x18', variant: 'disabled' },
    { page: 'system', size: '120x36', variant: 'failed' },
    { page: 'system', size: '60x18', variant: 'stale' },
  ];
  for (const scenario of extra) {
    const size = DAILY_SIZES.find((entry) => entry.name === scenario.size);
    scenarios.push({
      id: `daily-${scenario.page}-${scenario.size}-${scenario.variant}`,
      page: scenario.page,
      columns: size.columns,
      rows: size.rows,
      variant: scenario.variant,
    });
  }
  return scenarios;
}

/** The nine frames the user reviews, in review order. */
export function dailyBaselineIds() {
  return DAILY_BASELINE_PAGES.flatMap((page) =>
    DAILY_SIZES.map((size) => `daily-${page}-${size.name}-normal`),
  );
}

// --------------------------------------- section 4 pages (tasks 4.1–4.7)

export function dailyConnectionsModel(overrides = {}) {
  const rows = [
    {
      key: 'conn-1',
      target: 'api.github.com:443',
      rule: 'DOMAIN-SUFFIX',
      proxy: 'JP 东京 01 · IPLC 专线',
      chain: ['PROXY', '自动选择', 'JP 东京 01 · IPLC 专线'],
      downloadBytes: 1_572_864,
      uploadBytes: 20_480,
    },
    {
      key: 'conn-2',
      target: 'cdn.example.net:443',
      rule: 'IP-CIDR',
      proxy: 'US 洛杉矶 01 · 三网优化',
      chain: ['PROXY', 'US 洛杉矶 01 · 三网优化'],
      downloadBytes: 33_554_432,
      uploadBytes: 0,
    },
    {
      key: 'conn-3',
      target: null,
      rule: null,
      proxy: null,
      chain: [],
      downloadBytes: null,
      uploadBytes: null,
    },
  ];
  return {
    rows,
    total: rows.length,
    filter: '',
    focusedKey: 'conn-1',
    loadedAt: '2026-11-30T12:00:00.000Z',
    stale: false,
    error: null,
    loading: false,
    detailOpen: false,
    readError: null,
    ...overrides,
  };
}

export function dailyLogsModel(overrides = {}) {
  const rows = Array.from({ length: 18 }, (_, index) => {
    const level = index % 7 === 6 ? 'error' : index % 5 === 4 ? 'warning' : 'info';
    return {
      time: `2026-11-30T11:59:${String(index).padStart(2, '0')}.000Z`,
      type: level,
      payload:
        level === 'error'
          ? 'group PROXY test failed: all probes timed out'
          : level === 'warning'
            ? 'controller slow: retrying the operation poll'
            : 'profile alpha applied; generation gen_aaaaaaaaaaaaaaaaaaaaaaaa',
    };
  });
  return {
    rows,
    filter: '',
    paused: false,
    following: true,
    total: rows.length,
    offset: 0,
    loadedAt: '2026-11-30T12:00:00.000Z',
    readError: null,
    streamError: null,
    viewCleared: false,
    ...overrides,
  };
}

export function dailyActivityModel(overrides = {}) {
  const rows = [
    {
      operationId: 'op_aaaaaaaaaaaaaaaaaaaaaaaa',
      kind: 'proxy.test',
      state: 'running',
      stage: 'testing',
      acceptedAt: '2026-11-30T11:59:40.000Z',
      updatedAt: '2026-11-30T11:59:58.000Z',
      elapsedMs: 18_000,
      error: null,
      result: null,
      finishedAt: null,
    },
    {
      operationId: 'op_bbbbbbbbbbbbbbbbbbbbbbbb',
      kind: 'profile.refresh',
      state: 'failed',
      stage: 'applying',
      acceptedAt: '2026-11-30T11:55:00.000Z',
      updatedAt: '2026-11-30T11:57:30.000Z',
      elapsedMs: 150_000,
      error: { code: 'refresh_failed', message: 'download rejected: 403 Forbidden' },
      result: null,
      finishedAt: '2026-11-30T11:57:30.000Z',
    },
    {
      operationId: 'op_cccccccccccccccccccccccc',
      kind: 'profile.use',
      state: 'succeeded',
      stage: 'done',
      acceptedAt: '2026-11-30T11:50:00.000Z',
      updatedAt: '2026-11-30T11:50:12.000Z',
      elapsedMs: 12_000,
      error: null,
      result: '{"outcome":"applied_confirmed"}',
      finishedAt: '2026-11-30T11:50:12.000Z',
    },
    {
      operationId: 'op_dddddddddddddddddddddddd',
      kind: 'core.restart',
      state: 'cancelled',
      stage: 'queued',
      acceptedAt: '2026-11-30T11:40:00.000Z',
      updatedAt: '2026-11-30T11:40:01.000Z',
      elapsedMs: 1_000,
      error: null,
      result: null,
      finishedAt: '2026-11-30T11:40:01.000Z',
    },
  ];
  return {
    rows,
    total: 150,
    filter: 'all',
    focusedId: rows[0].operationId,
    detailOpen: false,
    loadedAt: '2026-11-30T12:00:00.000Z',
    readError: null,
    loading: false,
    page: { index: 1, hasNext: true, hasPrevious: false },
    ...overrides,
  };
}

export function dailySystemModel(overrides = {}) {
  return {
    core: { state: 'running', version: 'v1.19.29' },
    network: { mode: 'rule', tun: false, mixedPort: 7890, exitIp: '198.51.100.7' },
    settings: {
      modeDraft: 'rule',
      modeSaved: true,
      pendingRestart: false,
      revision: 7,
      pendingOperations: 1,
      diskUsedBytes: 1_073_741_824,
      diskFreeBytes: 10_737_418_240,
      loadedAt: '2026-11-30T12:00:00.000Z',
    },
    service: { name: 'clashtui-core', state: 'active' },
    instance: { backend: 'systemd', instanceId: 'inst_0123456789abcdef01234567' },
    doctor: [
      { id: 'core', status: 'ok', summary: 'controller socket answers' },
      { id: 'service', status: 'warn', summary: 'unit restarted twice this week' },
      { id: 'state', status: 'fail', summary: 'revision is behind the daemon' },
    ],
    problem: null,
    loading: false,
    ...overrides,
  };
}
