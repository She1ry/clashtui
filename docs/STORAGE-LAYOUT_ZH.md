# 存储、配置与备份

Language: [English](./STORAGE-LAYOUT.md) | [中文](./STORAGE-LAYOUT_ZH.md)

ClashTui 将用户期望配置保存在私有 YAML 中，将已提交的运行状态保存在独立的
托管实例中。退役的直接写入 `~/.config/clashtui/config.yaml` 与数据库不属于
当前托管运行时的输入。

## 路径

默认实例位于 `${XDG_DATA_HOME:-$HOME/.local/share}/clashtui/default`。用
`--instance=<DIR>` 或 `CLASHTUI_INSTANCE` 选择其他已有托管实例。

私有 YAML 位于绝对 `XDG_CONFIG_HOME` 下的
`${XDG_CONFIG_HOME}/clashtui/clashtui.yaml`；否则为
`${HOME}/.config/clashtui/clashtui.yaml`。同目录的 `<profile-id>.js` 文件绑定到
对应的稳定 profile ID。

## 托管实例目录

```text
<instance>/
  instance.json                         # 实例身份、后端和端点
  state/current.json                    # 已提交的严格运行状态
  user-config-reconciliation.json       # YAML 摘要与应用错误
  profiles/<id>/sources/<rev>/           # 来源内容和私有 URL 描述
  generations/<id>/                      # 不可变候选配置与清单
  runtime/current -> ../generations/...  # 核心使用的代次
  bin/versions/<version>/                # 已校验的 Mihomo 程序
  operations/ transactions/ locks/ logs/ run/
```

私有目录权限为 `0700`；状态、令牌、来源描述、用户 YAML 与脚本仅允许当前用户
访问。`state/current.json` 记录运行投影，不是第二份可编辑配置。完整 schema
见 [V2-DATA-MODEL.md](./V2-DATA-MODEL.md)。

## YAML schema v1

顶层只接受 `schemaVersion`、`activeProfileId`、`network`、`profiles` 和 `ui`。
未知字段或不支持的版本会报错；该文件不是任意 Mihomo 字段编辑器。

```yaml
schemaVersion: 1
activeProfileId: prof_0123456789abcdef01234567
network:
  ports:
    mixed: 7890
    http: null
    socks: null
    redir: null
    tproxy: null
  tun:
    enabled: false
profiles:
  - profileId: prof_0123456789abcdef01234567
    name: Home
    source:
      kind: url
      url: https://subscription.invalid/sub?token=EXAMPLE
    schedule:
      enabled: false
      intervalSeconds: null
    settings: {}
    selections: {}
ui:
  language: zh
```

profile 字段如下：

| 字段 | 支持内容 |
| --- | --- |
| `profileId` | 稳定的 `prof_<24 hex>` ID，不从显示名称或 URL 推导 |
| `name` | 非空显示名称 |
| `source` | `{kind: url, url: http(s)://…}` 或 `{kind: file, path: …}` |
| `schedule` | `enabled` 与 `intervalSeconds`；启用时为 300–604800 秒；本地文件不能定时刷新 |
| `settings` | `mixed-port`、`port`、`socks-port`、`redir-port`、`tproxy-port`、`allow-lan`、`mode`、`log-level`、`tun.enable` |
| `selections` | 代理组名到所选节点名的映射 |

`network.ports` 中端口为 0 到 65535 的整数或 `null`。共享端口只在该 profile
未指定对应值时生效；显式 profile 设置优先。共享 TUN 默认为关闭，
`profiles[].settings.tun.enable` 可为对应 profile 覆盖它。

配置目录为 `0700`，YAML 为 `0600`。TUI/CLI 通过摘要校验和原子替换写入同一文件；
管理后台观察目录变化并定期重读摘要。无效 YAML、未知字段、候选校验失败或网络
能力预检失败时，保留上一份可用运行代次并报告错误。

订阅 URL 可能含凭据，不要提交、发布或在 issue 中附上真实 `clashtui.yaml`。
公开示例使用 `.invalid` 保留域名和合成 token。

## 约定脚本

将 `<profile-id>.js` 放在 `clashtui.yaml` 同目录即可为对应稳定 ID 启用脚本；修改
显示名称不会改变绑定。脚本必须是当前用户所有的私有常规文件。它是受信任的
本地代码，以当前用户权限运行，不是沙箱插件。活动脚本修改会生成并校验候选；
失败时保留最后一份可用运行配置。详情见
[EXTENSION-HOOKS.md](./EXTENSION-HOOKS.md)。

## 升级迁移

已有托管 v2 实例首次启动且用户 YAML 不存在时，程序会导出稳定 ID、profile 来源、
名称、刷新计划、个人设置、节点选择和已启用脚本，并在 sidecar 中记录摘要。
该过程可重复且不会覆盖已有 YAML。退役的直接写入 `config.yaml` 与数据库不会
被读取、覆盖或删除。

## 备份与恢复

需要同时备份实例目录和用户配置目录。后者含订阅 URL 与脚本，应按秘密数据保护。
systemd/OpenRC 实例先在 TUI“系统”页面按 `X` 并确认停止核心，退出 TUI 后再停
manager；external 实例向前台 `service run` 进程发送 `SIGTERM`。

```bash
instance="$HOME/.local/share/clashtui/default"
case "${XDG_CONFIG_HOME:-}" in /*) config_base="$XDG_CONFIG_HOME" ;; *) config_base="$HOME/.config" ;; esac
config_root="$config_base/clashtui"
clashtui --instance="$instance" daemon stop
tar -C "$(dirname "$instance")" -czf clashtui-instance-backup.tgz "$(basename "$instance")"
tar -C "$(dirname "$config_root")" -czf clashtui-user-config-backup.tgz "$(basename "$config_root")"
```

以上服务命令适用于 systemd/OpenRC。恢复时，在原路径恢复两份归档，再启动实例。
程序包回滚不会降级实例或 YAML schema；schema 回退要恢复与旧程序匹配的备份。

## 端口与 TUN

探测在当前环境中运行。设置会在首个写操作前再次检查 controller 与 mixed 端口；
占用或无法确认空闲都会阻止操作，不会结束进程。TUN 需要当前环境可读写的
`/dev/net/tun` 字符设备以及 `CAP_NET_ADMIN`。程序不改变宿主机路由、防火墙、端口
映射或系统代理。故障处理见 [DIAGNOSTICS.md](./DIAGNOSTICS.md)。
