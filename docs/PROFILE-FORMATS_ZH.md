# 配置来源与 Mihomo 候选生成

Language: [English](./PROFILE-FORMATS.md) | [中文](./PROFILE-FORMATS_ZH.md)

当前维护版本在 Linux 上使用 **Mihomo YAML** 配置。每套配置使用稳定 ID；改显示名称
不会改变其来源或保存的节点选择。配置及期望设置保存在私有用户 YAML 中，运行状态和
生成文件保存在托管实例内。退役的 sing-box 和模板格式不会被读取。

## 配置来源

每套配置使用以下一种来源：

| 来源 | 行为 |
| --- | --- |
| `url` | 手动或按计划通过 HTTP(S) 获取远程订阅 |
| `file` | 读取本地 Mihomo YAML；不支持定时刷新 |

来源文件是 Mihomo YAML，可包含 Mihomo 支持的 `proxies`、`proxy-groups`、`rules`、
`proxy-providers`、`rule-providers` 和 `tun` 等字段。最终配置以安装的 Mihomo 核心
校验结果为准。

来源、刷新计划、个人设置和明确选择的节点都记录在私有 YAML 中。下面是经过脱敏的最小结构：

```yaml
schemaVersion: 1
activeProfileId: prof_0123456789abcdef01234567
network:
  ports: { mixed: 7890, http: null, socks: null, redir: null, tproxy: null }
  tun: { enabled: false }
profiles:
  - profileId: prof_0123456789abcdef01234567
    name: Example
    source: { kind: url, url: https://subscription.invalid/example }
    schedule: { enabled: false, intervalSeconds: null }
    settings: {}
    selections: {}
ui: { language: zh }
```

只接受文档定义的字段。配置级设置限于支持的端口、`allow-lan`、`mode`、`log-level`
和 `tun.enable`。共享端口及 TUN 默认值见
[STORAGE-LAYOUT_ZH.md](./STORAGE-LAYOUT_ZH.md#yaml-schema-v1)。未知键和不支持的
schema 版本会报错。

仓库示例必须使用虚构数据和保留的 `.invalid` 域名。不要提交真实订阅 URL、token 或用户配置。

## 定时刷新

URL 配置可以手动刷新，也可以按计划刷新；间隔为 300 到 604800 秒。有效的外部计划编辑
只会调整后续到期时间，不会立即获取订阅。本地文件配置不能设置计划。获取失败、脚本失败
或候选校验失败时，上一份已知可用的运行代次会保留。

重试、最近成功时间和下次到期时间等运行信息保存在实例中，不写入用户 YAML。日常操作见
[OPERATIONS_ZH.md](./OPERATIONS_ZH.md#配置与刷新)。

## 候选生成

应用或刷新配置时，ClashTui 读取保存的来源并生成候选代次，然后按文档顺序应用配置设置、
已保存的节点选择、覆写及适用的脚本/mixin。候选由托管的 Mihomo 核心校验后才会发布。
生成、校验或发布失败时，当前活动代次保持不变。运行状态和操作记录会区分已应用、待重启
保存或失败；详见 [DEPLOY-RECOVERY.md](./DEPLOY-RECOVERY.md)。

TUN 默认关闭。配置级 `tun.enable` 可覆盖共享设置。当前环境需要提供 `/dev/net/tun` 和
`CAP_NET_ADMIN`。需要重启核心的设置在候选校验通过后可以保存为待重启状态。

## 覆写与脚本

将 `<profile-id>.js` 放在 `clashtui.yaml` 同目录，会为对应稳定 ID 启用本地脚本。daemon
会监视活动配置的脚本，在编辑或移除后重新生成并校验候选。脚本属于受信任的本地代码，
以 daemon 用户权限运行，没有沙箱。移除同目录脚本后，会回退到该配置已托管的脚本绑定（如有）。

高级覆写系统按配置管理普通覆写、脚本资产和 mixin。导入的脚本版本默认保持固定；只有用户
明确启用源文件跟随后才会读取后续改动。优先级、脚本协议和运行限制见
[EXTENSION-HOOKS.md](./EXTENSION-HOOKS.md)。

## 相关文档

- [STORAGE-LAYOUT_ZH.md](./STORAGE-LAYOUT_ZH.md) — 用户 YAML schema 与私有路径
- [CLI-USAGE.md](./CLI-USAGE.md#profiles) — 配置来源命令
- [OPERATIONS_ZH.md](./OPERATIONS_ZH.md) — 服务与刷新
- [DEPLOY-RECOVERY.md](./DEPLOY-RECOVERY.md) — 候选与应用结果
