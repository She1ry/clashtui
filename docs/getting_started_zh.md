# ClashTui 入门指南

ClashTui 通过每个实例专属的 manager 管理 **Linux 上的 Mihomo**。终端界面和命令行都与该 manager 通信，Mihomo 则作为独立服务运行。本指南介绍当前维护的安装与使用流程。

Language: [English](./getting_started_en.md) | [中文](./getting_started_zh.md)

## 环境要求

ClashTui 支持 `amd64` 和 `arm64` Linux，需要 Node.js 22 或更高版本及 npm。设置不会按发行版 ID 拒绝主机；检测到 systemd 或 OpenRC 时使用原生服务，否则显示由环境已有启动入口调用的前台命令。注册原生服务可能需要管理员权限。设置会先列出特权命令并等待你确认。

## 安装

可以安装已发布的版本，也可以从源码仓库安装。

### 安装已发布版本

首个稳定 tag 计划使用 `v1.0.0`。只有在 [Releases 页面](https://github.com/She1ry/clashtui/releases) 出现该版本后才安装。完成审查后的源码快照和 release 发布后，稳定版资产即可匿名下载。

```bash
tag=v1.0.0
gh release download "$tag" --repo She1ry/clashtui --pattern 'clashtui-*'
sha256sum -c "clashtui-bootstrap-$tag.sh.sha256"
sha256sum -c "clashtui-node-$tag.tgz.sha256"
sh "clashtui-bootstrap-$tag.sh" --from "./clashtui-node-$tag.tgz"
```

bootstrap 会检查 Linux、架构、Node.js、npm 和程序包 SHA-256，然后将程序安装到 `$HOME/.local` 并启动首次设置。systemd、OpenRC 和无 init 环境都可以安装；服务能力会影响设置方式，不影响 bootstrap 的安装资格。bootstrap 不会自行提权。如果稳定版资产尚未发布，请使用有权限访问仓库的源码检出。

若要只安装程序包、稍后再设置实例，也可以直接安装已校验的 tarball：

```bash
npm install --global --prefix "$HOME/.local" "./clashtui-node-$tag.tgz"
```

### 从源码安装

程序可从公开发布仓库的源码检出安装：

```bash
git clone https://github.com/She1ry/clashtui.git
cd clashtui/packages/clashtui
npm ci
npm run install:linux -- --prefix "$HOME/.local"
```

如有需要，把用户级 `bin` 目录加入 `PATH`，然后启动程序：

```bash
export PATH="$HOME/.local/bin:$PATH"
clashtui --version
clashtui
```

干净检出安装出的版本号不应包含 `-dirty`。完整安装、回滚和服务注销步骤见 [INSTALL-LINUX.md](./INSTALL-LINUX.md)。

## 首次设置

没有选择实例且默认实例尚不存在时，运行 `clashtui` 会打开设置向导。默认实例目录是 `${XDG_DATA_HOME:-$HOME/.local/share}/clashtui/default`。向导会检查主机、询问实例与服务设置，并在修改系统前显示计划。请核对路径、端口、运行用户、核心版本和服务名称后再确认。

首次设置会创建托管实例并安装经过验证的 Mihomo 核心。它不会导入退役的直接写入格式，也不会删除旧文件。已有托管 v2 实例首次启动且用户 YAML 不存在时，迁移会将现有配置导出到 `clashtui.yaml`，并保留当前运行代次。新实例最初没有订阅，可以在“配置”页面添加，或使用 `profile add`。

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

manager 和 Mihomo 核心有独立生命周期。systemd/OpenRC 主机使用互相独立的原生服务；停止 manager 不会停止 Mihomo。无 init 实例会由设置向导显示 `clashtui --instance=<DIR> service run`，以前台方式管理两个进程。将该命令加入环境已有的启动入口；环境重启后是否自动启动取决于该入口是否再次调用它。发送 `SIGTERM` 会协调停止子进程，ClashTui 不会编辑外层启动入口。

```bash
clashtui daemon status
clashtui daemon start
clashtui daemon stop
clashtui service status
clashtui service start
```

以上原生服务命令适用于 systemd/OpenRC。external/无 init 实例应使用 `service run`，不要运行 `daemon start` 或 `service start`。首次设置会先显示服务计划；注销服务会保留实例数据。更多说明见 [INSTALL-LINUX.md](./INSTALL-LINUX.md#removing-services)。

## 升级与备份

把更新后的、已校验的程序包安装到同一个 prefix 即可升级。ClashTui 程序包和 Mihomo 核心分开维护：升级 ClashTui 不会升级或重启核心。核心维护使用 `clashtui core update` 和 `clashtui core rollback`。

实例目录包含状态、订阅源、代次、运行指针和核心程序。用户 YAML 与 `<profile-id>.js` 脚本位于 XDG 配置目录，因此要同时备份两处。原生实例先在 TUI“系统”页面按 `X` 并确认停止核心，退出 TUI 后再停止 manager；external 实例则向前台 `service run` 进程发送 `SIGTERM`。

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
