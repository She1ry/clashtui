# Linux 安装与首次设置

Language: [English](./INSTALL-LINUX.md) | [中文](./INSTALL-LINUX_ZH.md)

ClashTui 在 Linux 上以托管实例运行 Mihomo。systemd/OpenRC 主机使用独立的
manager 与核心服务；其他环境可由已有启动入口调用 `service run` 前台管理器。

## 环境要求

| 项目 | 要求 |
| --- | --- |
| 系统 | Linux；不按发行版 ID 拒绝 |
| 架构 | `amd64` 或 `arm64` |
| 运行时 | Node.js 22 或更高版本、npm |
| 服务方式 | systemd、OpenRC，或环境已有的启动入口 |

未列入验收矩阵的 Linux 组合按尽力支持处理。TUN 默认关闭。程序不会
修改系统代理、宿主机路由、宿主机端口映射，也不会结束无关进程。

## 安装程序

从公开发布仓库的源码检出安装：

```bash
git clone https://github.com/She1ry/clashtui.git
cd clashtui/packages/clashtui
npm ci
npm run install:linux -- --prefix "$HOME/.local"
export PATH="$HOME/.local/bin:$PATH"
clashtui --version
```

首个稳定 tag 计划使用 `v1.0.0`。只在 [Releases 页面](https://github.com/She1ry/clashtui/releases)
出现该 tag 及资产后安装：

```bash
tag=v1.0.0
gh release download "$tag" --repo She1ry/clashtui --pattern 'clashtui-*'
sha256sum -c "clashtui-bootstrap-$tag.sh.sha256"
sha256sum -c "clashtui-node-$tag.tgz.sha256"
sh "clashtui-bootstrap-$tag.sh" --from "./clashtui-node-$tag.tgz"
```

bootstrap 会验证 SHA-256、运行时和架构；`--dry-run` 不会下载或写入。稳定
发布使用新公开仓库 `She1ry/clashtui` 的审查快照，不包含旧仓库历史。稳定 tag
发布前要完成源码隐私扫描并验证匿名资产下载；旧仓库 `She1ry/mihomo-tui`
继续保持私有。

## 首次设置

交互式运行 `clashtui`。默认实例目录是
`${XDG_DATA_HOME:-$HOME/.local/share}/clashtui/default`。向导会检查主机、端口、
服务归属和核心来源，并在创建实例或下载核心前展示计划。检查端口时，若
端口已占用或无法确认空闲，设置会停止并允许你改选；不会停止占用进程。

systemd/OpenRC 会配置 manager 与 Mihomo 两个独立服务。无 init 主机会打印
前台命令，例如：

```sh
exec clashtui --instance="$HOME/.local/share/clashtui/default" service run
```

将命令加入环境已有的启动入口。前台管理器监督 manager 和 Mihomo；关闭
TUI 不会停止它们，环境重启后只有在启动入口再次调用该命令时才会恢复。
`SIGTERM` 会协调停止子进程。ClashTui 不编辑外层启动入口，也不创建嵌套容器。

## 用户配置、端口与 TUN

用户配置位于 `${XDG_CONFIG_HOME}/clashtui/clashtui.yaml`；若
`XDG_CONFIG_HOME` 不是绝对路径，则使用 `${HOME}/.config/clashtui/clashtui.yaml`。
目录权限为 `0700`，YAML 与同目录脚本为 `0600`。YAML 保存支持的 profile、刷新
计划、端口、TUN 和界面语言。未知键会报错，不会作为任意 Mihomo 配置应用。

已有托管 v2 实例首次启动时，如果 YAML 不存在，程序会导出现有 profile、
来源、计划、个人设置、选择和已启用脚本，并保留活动代次。退役的直接写入
`config.yaml` 与数据库不会被读取、覆盖或删除。

新文件默认 `network.tun.enabled: false`。启用 TUN 需要当前环境能访问字符设备
`/dev/net/tun`，并拥有 `CAP_NET_ADMIN`。容器操作者需通过容器运行时提供设备和
能力；ClashTui 不修改容器定义或宿主机网络。活动 TUN 变更会先生成并校验候选，
然后显示为待核心重启状态。

将 `<profile-id>.js` 放在 YAML 同目录会自动启用对应 profile 的脚本。脚本是
受信任的本地代码，以当前用户权限运行；请与 YAML 一起保护和备份。

## 日常命令

```bash
clashtui
clashtui status
clashtui doctor
clashtui profile list
clashtui profile add --name home --url https://example.invalid/subscription
clashtui core update
clashtui core rollback
```

`doctor` 默认只读；`--network` 才会访问外部网络。schedule 与 YAML 同步；外部
编辑有效计划不会立即下载订阅。见 [CLI-USAGE.md](./CLI-USAGE.md) 与
[TUI-GUIDE.md](./TUI-GUIDE.md)。

## 升级、备份与恢复

ClashTui 程序包和 Mihomo 核心独立升级。安装新程序包不会覆盖实例或用户配置；
程序包回滚也不会自动降级状态 schema。备份时要包含实例目录和 XDG 配置目录，
因为后者含订阅 URL 与脚本。

systemd/OpenRC 实例先停核心、再停 manager；external 实例向前台 `service run`
进程发送 `SIGTERM`。

原生后端备份前，先在 TUI“系统”页面按 `X` 并确认停止核心，退出 TUI 后再停 manager：

```bash
instance="$HOME/.local/share/clashtui/default"
case "${XDG_CONFIG_HOME:-}" in /*) config_base="$XDG_CONFIG_HOME" ;; *) config_base="$HOME/.config" ;; esac
config_root="$config_base/clashtui"
clashtui --instance="$instance" daemon stop
tar -C "$(dirname "$instance")" -czf clashtui-instance-backup.tgz "$(basename "$instance")"
tar -C "$(dirname "$config_root")" -czf clashtui-user-config-backup.tgz "$(basename "$config_root")"
```

上面的服务命令适用于原生后端。external 后端应先停止其前台管理器。恢复时，
在同一路径恢复两份归档，再启动实例。请将归档保存在受保护的位置。

## 常见问题

| 情况 | 处理方式 |
| --- | --- |
| 缺少 Node.js、npm 或不支持的架构 | 满足 Linux、`amd64`/`arm64`、Node.js 22+ 和 npm 后重新运行；发行版 ID 不作为门槛 |
| 找不到 `clashtui` | 将 `$HOME/.local/bin` 加入 `PATH` |
| 无 systemd/OpenRC | 将向导给出的 `service run` 放入环境已有启动入口 |
| 端口占用或探测失败 | 选择其他端口或退出；程序不会杀进程 |
| TUN 不可用 | 提供 `/dev/net/tun` 与 `CAP_NET_ADMIN`，或保持 TUN 关闭 |
| YAML 无效 | 按错误路径修复；上一份可用运行配置会继续保留 |

更多诊断见 [DIAGNOSTICS.md](./DIAGNOSTICS.md)，完整存储与备份规则见
[STORAGE-LAYOUT.md](./STORAGE-LAYOUT.md)。
