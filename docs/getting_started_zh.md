# ClashTui 入门指南

ClashTui 用于在 **Linux 上管理 Mihomo**，提供终端界面、命令行和后台管理服务。它不提供订阅或代理节点。

Language: [English](./getting_started_en.md) | [中文](./getting_started_zh.md)

## 安装前需要什么

需要 `amd64` 或 `arm64` Linux、Node.js 22 或更高版本、npm 和 `curl`。如果还没有 Node.js，请先安装 [Node.js LTS](https://nodejs.org/en/download)。

## 安装最新稳定版

大多数用户只需复制下面这一行，在终端中运行：

```sh
curl -fsSL https://github.com/She1ry/clashtui/releases/latest/download/clashtui-bootstrap.sh | sh
```

安装器会自动下载最新稳定版、校验 SHA-256、安装到 `$HOME/.local`，然后打开首次设置。不需要选择 tag，也不用手动下载校验文件。安装器不会自动提权；首次设置会先显示计划执行的操作，等你确认后才会应用系统更改。若环境不符合要求，安装器会说明原因并停止。

## 第一次使用

设置完成后，ClashTui 会在终端中打开。以后要再次打开时，运行：

```sh
$HOME/.local/bin/clashtui
```

添加并使用自己的订阅：

1. 按 `3` 打开“配置”，再按 `a`，输入你的 Mihomo 订阅链接。
2. 选中该配置并按 `u` 使用它。
3. 按 `2` 打开“节点”，选中要使用的节点。

按 `?` 查看帮助，按 `q` 退出。ClashTui 不会修改系统代理设置。如果主机没有 systemd 或 OpenRC，设置时会额外显示一条启动命令；详情见 [Linux 安装指南](./INSTALL-LINUX_ZH.md)。

如果只是想安装和使用 ClashTui，下面的命令参考和设置细节可以先跳过。

## 从源码安装（开发者）

```bash
git clone https://github.com/She1ry/clashtui.git
cd clashtui/packages/clashtui
npm ci
npm run install:linux -- --prefix "$HOME/.local"
```

干净的源码检出安装后，版本号不应包含 `-dirty`。固定版本、离线安装、回滚和服务注销见 [Linux 安装指南](./INSTALL-LINUX_ZH.md)。

## 选择实例

默认实例会自动选中。选择其他实例时，把全局参数放在命令前面：

```bash
clashtui --instance=/srv/clashtui status
```

也可以为当前 shell 设置环境变量：

```bash
export CLASHTUI_INSTANCE=/srv/clashtui
clashtui status
```

`--instance=<DIR>` 用于选择已有的托管实例，不会初始化或修复目录。实例设置和选择的详情见 [INSTALL-LINUX.md](./INSTALL-LINUX.md#after-setup)。

## 使用终端界面

运行 `clashtui` 打开当前选中的托管实例。按 `?` 查看帮助，按 `Ctrl+K` 搜索可用动作，按 `q` 退出。

| 按键 | 页面 | 常用操作 |
| --- | --- | --- |
| `1` | 总览 | `e` 检测出口 IP，`p` 打开节点，`f` 刷新当前配置，`S` 切换配置 |
| `2` | 节点 | `j`/`k` 移动，`Enter` 选择节点，`t` 测试当前组，`/` 过滤，`]` 切换组 |
| `3` | 配置 | `a` 添加配置，`u` 使用该配置，`f` 刷新，`e` 编辑刷新间隔，`X` 删除 |
| `4` | 连接 | `Enter` 查看详情，`x` 关闭当前连接，`X` 确认后关闭全部连接 |
| `5` | 日志 | `Space` 暂停或跟随，`j`/`k` 滚动，`/` 过滤，`c` 清空本地视图 |
| `6` | 活动 | `Enter` 查看操作详情，`f` 过滤，`n`/`p` 翻页，`c` 取消运行中的操作 |
| `7` | 系统 | `m` 切换模式，`Enter` 保存设置，`R` 重启、`X` 停止、`U` 更新、`B` 回滚核心 |

有破坏性的操作会要求确认。完整按键和工作流程见 [TUI-GUIDE.md](./TUI-GUIDE.md)。

## 使用命令行

命令行与终端界面使用同一个托管实例。下面的示例使用默认实例；如需选择其他实例，在命令前加上 `--instance=/path/to/instance`。

```bash
clashtui status
clashtui doctor
clashtui profile list
clashtui profile add --name home --url https://example.invalid/subscription
clashtui profile refresh --name home
clashtui profile use --name home
clashtui core status
clashtui core update
clashtui core rollback
```

本地 Mihomo 配置可用 `profile add --file ./profile.yaml` 添加。订阅可手动刷新，也可按已设置的计划刷新；本地文件配置不支持定时刷新。`doctor` 是只读诊断，只有 `--network` 会执行外部网络检查。

JSON 输出和各命令选项见 [CLI-USAGE.md](./CLI-USAGE.md)。脚本绑定与进阶覆盖功能见 [EXTENSION-HOOKS.md](./EXTENSION-HOOKS.md)。

## 编辑用户配置

私有配置文件在绝对 `XDG_CONFIG_HOME` 下为 `${XDG_CONFIG_HOME}/clashtui/clashtui.yaml`；否则为 `$HOME/.config/clashtui/clashtui.yaml`。它保存支持的订阅来源、刷新计划、常用端口、TUN 与界面语言。TUI/CLI 修改会写回同一文件；管理后台会协调有效的外部编辑。未知字段或无效值会报告错误，保留最后一份可用运行配置。

新文件默认关闭 TUN。启用时，当前 Linux 环境必须能访问 `/dev/net/tun`，且进程拥有 `CAP_NET_ADMIN`。在 YAML 同目录放置匹配的 `<profile-id>.js` 文件会自动启用该配置的脚本。脚本是受信任的本地代码，以当前用户权限运行；备份时应同时保存 YAML 和脚本。支持字段及文件权限见 [STORAGE-LAYOUT.md](./STORAGE-LAYOUT.md)。

## Manager 与核心服务

manager 和 Mihomo 核心有独立生命周期。systemd/OpenRC 主机使用互相独立的原生服务；停止 manager 不会停止 Mihomo。无 init 实例在首次设置确认后会自动启动，并进入界面；之后运行 `clashtui` 也会自动检查并启动服务。关闭 TUI 或断开 SSH 不会停止服务，启动日志保存在实例目录下私有的 `run/startup.log`。VM 或容器重启后，要自动启动则把 `clashtui --instance=<DIR> service run` 加入环境已有的启动入口；`SIGTERM` 会协调停止子进程，ClashTui 不会编辑外层启动入口。

```bash
clashtui daemon status
clashtui daemon start
clashtui daemon stop
clashtui service status
clashtui service start
```

以上原生服务命令适用于 systemd/OpenRC。external/无 init 实例运行 `clashtui` 即可启动 manager 与核心；`service run` 用于加入环境启动入口，以便重启后恢复。首次设置会先显示服务计划；注销服务会保留实例数据。更多说明见 [INSTALL-LINUX.md](./INSTALL-LINUX.md#removing-services)。

## 升级与备份

把更新后的、已校验的程序包安装到同一个 prefix 即可升级。ClashTui 程序包和 Mihomo 核心分开维护：升级 ClashTui 不会升级或重启核心。核心维护使用 `clashtui core update` 和 `clashtui core rollback`。

实例目录包含状态、订阅源、代次、运行指针和核心程序。用户 YAML 与 `<profile-id>.js` 脚本位于 XDG 配置目录，因此要同时备份两处。原生实例先在 TUI“系统”页面按 `X` 并确认停止核心，退出 TUI 后再停止 manager；external 实例查看 `service status --json` 中的 launcher PID，向该进程发送 `SIGTERM`。

```bash
instance="$HOME/.local/share/clashtui/default"
# 仅当 XDG_CONFIG_HOME 是绝对路径时才使用。
case "${XDG_CONFIG_HOME:-}" in /*) config_base="$XDG_CONFIG_HOME" ;; *) config_base="$HOME/.config" ;; esac
config_root="$config_base/clashtui"
# 原生服务后端：在 TUI 停止核心后，再停 manager。
clashtui --instance="$instance" daemon stop
tar -C "$(dirname "$instance")" -czf "clashtui-instance-$(date +%Y%m%d-%H%M%S).tgz" "$(basename "$instance")"
tar -C "$(dirname "$config_root")" -czf "clashtui-user-config-$(date +%Y%m%d-%H%M%S).tgz" "$(basename "$config_root")"
```

请在同一路径恢复两份归档后再启动实例。归档包含订阅与脚本，请保持私有。回滚程序包会重新安装旧版本，不会降级实例状态或 YAML。完整步骤见 [INSTALL-LINUX.md](./INSTALL-LINUX.md#upgrade-and-rollback)。

## 常见问题

- **Node.js 版本错误：** 检查 `node --version`，并确认 `PATH` 找到的是 22 或更高版本。
- **找不到 `clashtui`：** 将 `$HOME/.local/bin` 加入 `PATH`，然后重新打开 shell。
- **manager 未运行：** 对选中的实例运行 `clashtui --instance=/path/to/instance daemon start`。
- **配置列表为空：** 在“配置”页面添加 URL 或本地 Mihomo 配置，也可以运行 `profile add`。
- **设置报告端口冲突：** 换一个端口或退出。检查只发生在当前网络命名空间；若无法确认端口空闲会阻止设置，也不会停止监听进程。
- **无法启用 TUN：** 给当前环境提供 `/dev/net/tun` 和 `CAP_NET_ADMIN`，或保持 TUN 关闭。程序不会改宿主机路由、端口映射或系统代理。
- **没有 systemd/OpenRC：** 将 `service run` 命令放入环境已有的启动入口；环境重启后是否自动运行取决于该入口。
- **设置中断：** 再次运行 `clashtui`；向导会复用已验证步骤并说明尚未完成的部分。

可运行 `clashtui doctor` 查看只读诊断。命令输出和恢复步骤见 [CLI-USAGE.md](./CLI-USAGE.md) 与 [INSTALL-LINUX.md](./INSTALL-LINUX.md)。
