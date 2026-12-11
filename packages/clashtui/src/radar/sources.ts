/**
 * Declared source list for the monthly ecosystem radar.
 *
 * This file is data, not logic: adding or dropping a source, changing its quota,
 * or widening its keyword set is meant to be a one-line edit. `why` is required so
 * the reason for watching a project stays in the repository instead of in a
 * conversation.
 *
 * Two entries were renamed upstream and are configured under their current names;
 * `why` records the old name, because GitHub's redirect makes the change invisible
 * to a plain `curl`.
 */

import type { SourceSpec } from './types.js';

/**
 * Words that make an upstream change worth a clashtui maintainer's minute.
 *
 * Deliberately about behaviour we implement or depend on (generated config,
 * overrides, DNS/TUN, controller API, service management), not about UI polish.
 */
const MIHOMO_KEYWORDS = [
  'config',
  'dns',
  'tun',
  'rule',
  'provider',
  'controller',
  'api',
  'secret',
  'listener',
  'proxy-group',
  'snell',
  'hysteria',
  'tuic',
] as const;

const SERVICE_KEYWORDS = [
  'override',
  'mixin',
  'sub-rules',
  'listeners',
  'dns',
  'tun',
  'service',
  'systemd',
  'provider',
  'subscription',
  'profile',
  'api',
  'linux',
] as const;

const TUI_KEYWORDS = [
  'tui',
  'cli',
  'mihomo',
  'proxy',
  'systemd',
  'tun',
  'dns',
  'terminal',
] as const;

export const SOURCES: readonly SourceSpec[] = [
  {
    slug: 'mihomo',
    repo: 'MetaCubeX/mihomo',
    why: '我们生成配置、调用 controller、探测内核状态所依赖的契约来源。字段名、默认值、API body 都在这里漂移。',
    keywords: [...MIHOMO_KEYWORDS],
    watchPaths: ['docs/', 'config/'],
    quota: 6,
    staleAfterDays: 90,
  },
  {
    slug: 'cqshell',
    repo: 'ZyphrZero/CqShell',
    why: '场景最接近的同行：Rust TUI + CLI、Debian/Ubuntu、mihomo 工作台、TUN/systemd。它的取舍可以直接对照。',
    keywords: [...TUI_KEYWORDS, 'tproxy', 'iptables', 'nftables'],
    watchPaths: [],
    quota: 5,
    staleAfterDays: 180,
  },
  {
    slug: 'clash-verge-rev',
    repo: 'clash-verge-rev/clash-verge-rev',
    why: '用户量最大的客户端；它的 bugfix 列表是"真实世界里会坏在哪"的免费语料，尤其是服务模式、TUN、DNS 覆写。',
    keywords: [...SERVICE_KEYWORDS],
    watchPaths: [],
    quota: 5,
    staleAfterDays: 90,
  },
  {
    slug: 'shellcrash',
    repo: 'juewuy/ShellCrash',
    why: '无 GUI 的 headless Linux 路线（tproxy/TUN/守护进程）。注意它的 release 节奏远慢于开发，活性要看 pushed_at。',
    keywords: [...SERVICE_KEYWORDS, 'tproxy', 'iptables', 'nftables', 'docker'],
    watchPaths: [],
    quota: 4,
    staleAfterDays: 180,
  },
  {
    slug: 'metacubexd',
    repo: 'MetaCubeX/metacubexd',
    why: 'mihomo REST 契约的独立消费者。它对 tun stack、provider、连接字段的处理最能暴露 API 的实际可接受值。',
    keywords: [...SERVICE_KEYWORDS, 'connections', 'proxies', 'rules'],
    watchPaths: [],
    quota: 3,
    staleAfterDays: 90,
  },
  {
    slug: 'clash-party',
    repo: 'mihomo-party-org/clash-party',
    why: '原名 mihomo-party。它的"受控设置/覆写"语义与本仓库 profile-overrides 同题，可对照我们没覆盖的分支。',
    keywords: [...SERVICE_KEYWORDS, 'controlled', 'mcp'],
    watchPaths: [],
    quota: 4,
    staleAfterDays: 180,
  },
  {
    slug: 'clashctl',
    repo: 'nelvko/clashctl',
    why: '原名 clash-for-linux-install。Linux 安装与服务托管的同类实现，对应我们的 install-linux 与 systemd timer。',
    keywords: [...SERVICE_KEYWORDS, 'install', 'upgrade', 'uninstall', 'openrc'],
    watchPaths: [],
    quota: 3,
    staleAfterDays: 180,
  },
  {
    slug: 'clashtui',
    repo: 'JohanChane/clashtui',
    why: '本仓库的祖源。频率低、成本几乎为零；若上游出现我们仍需要的改动，应在这里先看到。',
    keywords: ['profile', 'template', 'override', 'tui', 'cli', 'service'],
    watchPaths: [],
    quota: 3,
    staleAfterDays: 365,
  },
];
