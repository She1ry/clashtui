# Linux 安装与首次设置

Language: [English](./INSTALL-LINUX.md) | [中文](./INSTALL-LINUX_ZH.md)

ClashTui 用于在 **Linux 上管理 Mihomo**。它不提供订阅或代理节点，也不会修改系统代理设置。

新设置不会导入退役的直接写入配置文件，也不会删除这些旧文件。已有托管 v2
实例仅在用户 YAML 不存在时导出到新 YAML。

## 安装要求

- `amd64` 或 `arm64` Linux。
- Node.js 22 或更高版本，以及 npm。
- 运行下面一键命令需要 `curl`。（bootstrap 脚本本身也支持 `wget`。）
- 自动注册服务需要系统正在运行 systemd 或 OpenRC。没有这两者时，向导会给出一条可加入现有启动入口的命令。

如果还没有 Node.js，请先安装 [Node.js LTS](https://nodejs.org/en/download)。安装器会检查运行环境；缺少要求时会说明原因并停止。它不会自动安装系统软件包或自行提权。

TUN 默认关闭。ClashTui 不会修改宿主机路由、宿主机端口映射或系统代理，也不会停止已有进程。

## 一键安装（推荐）

安装最新稳定版只需运行这一行：

```sh
curl -fsSL https://github.com/She1ry/clashtui/releases/latest/download/clashtui-bootstrap.sh | sh
```

安装器会下载最新稳定版、校验 SHA-256、安装到 `$HOME/.local`，然后启动首次设置。即使用 `curl | sh` 启动，交互界面也会连接回当前终端。以后更新时再次运行同一行即可；实例和用户配置与程序包分开保存。

如果终端提示找不到 `clashtui`，可以直接运行：

```sh
$HOME/.local/bin/clashtui
```

`export PATH="$HOME/.local/bin:$PATH"` 只对当前 shell 生效。要让之后的 Bash
交互 shell 也能找到命令，把这一行加入 `~/.bashrc`。安装器会分别打印临时和持久
配置命令，不会自动编辑 shell profile。

## 固定安装某个版本（进阶）

大多数用户使用上面的一键安装即可。如需固定版本，先确认版本出现在 [Releases 页面](https://github.com/She1ry/clashtui/releases)，再下载并校验资产：

```bash
tag=v1.0.2
gh release download "$tag" --repo She1ry/clashtui --pattern 'clashtui-*'
sha256sum -c "clashtui-bootstrap-$tag.sh.sha256"
sha256sum -c "clashtui-node-$tag.tgz.sha256"
sh "clashtui-bootstrap-$tag.sh" --from "./clashtui-node-$tag.tgz"
```

bootstrap 也可以自行下载指定 tag 的程序包：

```sh
sh clashtui-bootstrap-v1.0.2.sh --tag v1.0.2
```

离线或本地安装时，`--from FILE` 要求 tarball 旁边有匹配的 `.sha256` 文件。摘要无法验证时，安装器会拒绝安装。

## 从源码安装（开发者）

```bash
git clone https://github.com/She1ry/clashtui.git
cd clashtui/packages/clashtui
npm ci
npm run install:linux -- --prefix "$HOME/.local"
```

从干净源码检出安装的版本号不应包含 `-dirty`。

## Bootstrap 选项

| 选项 | 作用 |
| --- | --- |
| `--tag <TAG>` | 安装指定版本（默认使用最新稳定版） |
| `--prefix <DIR>` | 选择当前用户可写的安装目录（默认 `$HOME/.local`） |
| `--from <FILE>` | 安装本地 tarball；旁边必须有 `.sha256` 文件 |
| `--dry-run` | 显示计划，不下载或写入文件 |
| `--no-setup` | 只安装程序，不启动首次设置 |
| `--yes` | 跳过安装确认；系统设置仍会单独等待你确认 |

## 首次设置

交互式运行 `clashtui`。默认实例目录是
`${XDG_DATA_HOME:-$HOME/.local/share}/clashtui/default`。向导会检查主机、端口、
服务归属和核心来源，并在创建实例或下载核心前展示计划。检查端口时，若
端口已占用或无法确认空闲，设置会停止并允许你改选；不会停止占用进程。

systemd/OpenRC 会配置 manager 与 Mihomo 两个独立服务。无 init 主机完成设置后，
服务已经准备好，但还没有启动。在终端 A 运行前台 launcher 并保持它运行；在
终端 B 打开 TUI：

```sh
"$HOME/.local/bin/clashtui" --instance="$HOME/.local/share/clashtui/default" service run
"$HOME/.local/bin/clashtui" --instance="$HOME/.local/share/clashtui/default"
```

第一条命令会一直在前台监督 manager 和 Mihomo；关闭 TUI 不会停止它们。SSH
断开后仍要运行，可在 `tmux` 或 `screen` 中启动 launcher 并 detach。detach 不能
让进程跨越 VM 或容器重启；要在重启后自动恢复，把第一条命令加入环境已有的启动
入口，例如容器入口：

```sh
exec "$HOME/.local/bin/clashtui" --instance="$HOME/.local/share/clashtui/default" service run
```

`SIGTERM` 会协调停止子进程。ClashTui 不编辑外层启动入口，也不创建嵌套容器。

### 首次设置时使用 GitHub 镜像

如果这台机器能访问 GitHub 反代，但直接访问 GitHub 超时，可在首次设置时指定
HTTPS 镜像地址：

```sh
CLASHTUI_GITHUB_MIRROR_BASE=https://gh-proxy.org "$HOME/.local/bin/clashtui"
```

镜像需要同时支持 GitHub 发布信息 API 路径和发布资产路径。ClashTui 只发送公开
GET 请求；Mihomo 版本信息和核心压缩包都会经由该镜像获取。镜像也提供发布信息、
摘要和下载内容，因此请选择你信任的 HTTPS 镜像。摘要校验能发现内容与镜像所报
摘要不一致的情况；如果镜像同时替换摘要和压缩包，摘要本身无法验证镜像身份。
该设置只影响首次安装核心，不改变 ClashTui 程序包的下载或后续核心维护命令。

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
