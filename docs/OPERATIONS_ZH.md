# 运行与日常操作

Language: [English](./OPERATIONS.md) | [中文](./OPERATIONS_ZH.md)

ClashTui 在 Linux 托管实例中运行 Mihomo。终端界面和命令行把业务操作发送给实例
manager。systemd/OpenRC 下 manager 和核心各自有生命周期；也可以由环境已有启动
入口调用前台管理器，让它同时管理两者。

## 服务模式

| 实例后端 | 生命周期 | 启动方式 |
| --- | --- | --- |
| `systemd` | manager 与核心分别由服务单元管理 | 为该实例安装原生服务单元 |
| `openrc` | manager 与核心分别由服务管理 | 为该实例安装原生服务 |
| `external` | manager 与核心组成一组后台服务 | 交互式运行 `clashtui` 时按需自动启动；把 `service run` 加入环境启动入口以支持重启恢复 |

查看状态：

```bash
clashtui --instance=/srv/clashtui service status --json
clashtui --instance=/srv/clashtui daemon status --json
```

`service` 命令管理 Mihomo 核心服务；`daemon` 命令管理 manager。原生后端执行
`daemon stop` 会停止 manager，核心仍继续运行。可在 TUI“系统”页面按 `X` 停止核心，
或按 `R` 重启核心，操作前会要求确认。`service remove` 注销核心服务并保留实例数据。
external 后端由 `service run` 同时托管两进程；向前台管理器发送 `SIGTERM` 会停止两者。

`service install` 和 `service remove` 不会修改外部启动入口。`service status --json` 会
报告 launcher PID；向该 PID 发送 `SIGTERM` 可同时停止 manager 和核心。安装原生服务前，
向导会先显示需提权的操作。

## 配置与刷新

配置使用稳定 ID 管理，可来自远程订阅 URL 或本地 Mihomo YAML。期望来源、计划、个人
设置和节点选择通过私有用户 YAML 同步。CLI 可使用 `profile add`、`profile refresh`、
`profile use`；详见 [CLI-USAGE.md](./CLI-USAGE.md#profiles)。

远程配置支持手动刷新和定时刷新。本地文件配置不按计划刷新。计划间隔为 300 至
604800 秒。修改间隔只影响之后的调度，不会立刻下载订阅。候选配置失败时会保留上一份
已知可用的运行代次。

## Mihomo 核心维护

核心与 npm 程序包和实例数据分开管理：

```bash
clashtui --instance=/srv/clashtui core --json status
clashtui --instance=/srv/clashtui core --json update
clashtui --instance=/srv/clashtui core --json rollback
```

核心下载会校验发布元数据和摘要。更新失败时保留先前核心。升级 ClashTui 程序包不会
升级或重启 Mihomo。

## 配置文件与脚本

绝对 `XDG_CONFIG_HOME` 下的 `${XDG_CONFIG_HOME}/clashtui/`（否则为
`$HOME/.config/clashtui/`）中的用户 YAML 是期望配置来源。daemon 会监视外部修改，并以
原子方式写回 TUI/CLI 修改。YAML 无效、脚本失败或 Mihomo 拒绝候选时，都会保留最后一份
可用运行配置。

YAML 同目录脚本是受信任的本地代码，以实例用户身份运行，没有沙箱，也不会获得服务注册
权限。请保护并与实例目录一起备份 YAML 和脚本，详见
[STORAGE-LAYOUT_ZH.md](./STORAGE-LAYOUT_ZH.md)。

## 诊断与网络边界

`clashtui doctor` 默认只读；只有 `--network` 会访问公共网络端点。端口和 TUN 检查在当前
Linux 环境运行，不会结束监听进程、改宿主机路由、设置宿主机端口映射或修改系统代理。
TUN 默认关闭；启用时要求可访问 `/dev/net/tun` 并具备 `CAP_NET_ADMIN`。结果和错误含义见
[DIAGNOSTICS_ZH.md](./DIAGNOSTICS_ZH.md)。
