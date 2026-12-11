# ClashTui

**在终端管理 Mihomo。** ClashTui 为 Linux 提供终端界面、命令行和按
实例运行的管理后台。

Language: [English](./README.md) | [中文](./README_ZH.md)

![ClashTui 总览界面，默认使用中文](docs/ui-previews/optimize-tui-daily-experience/daily-overview-120x36-normal.png)

## 功能

- 管理 URL 和本地 Mihomo 配置、定时刷新与代理组选择。
- 查看连接、日志、诊断和操作记录。
- 独立管理 Mihomo 核心，支持校验后的更新与回滚。
- 使用私有 YAML 配置，并可按配置启用脚本和 mixin。

## Linux 环境要求

- `amd64` 或 `arm64` Linux。
- Node.js 22 或更高版本及 npm。
- systemd 或 OpenRC 原生服务；也可以由环境已有的启动入口运行前台管理器。

安装检查所需能力，不按发行版名称拒绝环境。运行时和架构检查通过的
其他 Linux 发行版可以继续设置；未列入验收矩阵的组合按尽力支持处理。

## 安装

从 [GitHub Releases](https://github.com/She1ry/clashtui/releases) 选择已发布的
tag。首个稳定版本计划使用 `v1.0.0`；只有在其发布资产出现后才能安装该 tag。
带有 `alpha`、`beta` 或 `rc` 后缀的 tag 属于预发布版。

```bash
tag=v1.0.0
gh release download "$tag" --repo She1ry/clashtui --pattern 'clashtui-*'
sha256sum -c "clashtui-bootstrap-$tag.sh.sha256"
sha256sum -c "clashtui-node-$tag.tgz.sha256"
sh "clashtui-bootstrap-$tag.sh" --from "./clashtui-node-$tag.tgz"
```

bootstrap 会在安装前按 SHA-256 sidecar 校验程序包。`--dry-run` 只显示计划，
不会下载或写文件。首次设置会先列出路径、端口、核心版本和服务操作供你检查。

新设置不会导入退役的直接写入配置文件，也不会删除这些旧文件。已有托管 v2
实例仅在用户 YAML 不存在时导出到新 YAML。

公开发布仓库为 `She1ry/clashtui`。完成审查后的源码快照和 release 资产发布后，
即可匿名下载稳定版。

## 配置与安全

用户配置文件位于绝对 `XDG_CONFIG_HOME` 下的
`${XDG_CONFIG_HOME}/clashtui/clashtui.yaml`，否则使用
`${HOME}/.config/clashtui/clashtui.yaml`，保存支持的配置、刷新计划、
端口、TUN 和界面选项。新配置默认关闭 TUN。YAML 同目录中匹配
`<profile-id>.js` 的文件会为该配置启用受信任的本地脚本。订阅 URL 可能包含
凭据，脚本以当前用户权限运行；请保持 YAML 与脚本为私有文件。

Mihomo 核心独立维护，使用 `clashtui core update` 和 `clashtui core rollback`。

端口与 TUN 只在当前 Linux 环境中检查。ClashTui 不会结束端口占用进程、不配置
宿主机端口映射，也不修改系统代理。服务、备份和故障排除步骤见[中文入门指南](docs/getting_started_zh.md)。

## 文档

- [Linux 安装、升级与回滚](docs/INSTALL-LINUX_ZH.md)
- [TUI 指南](docs/TUI-GUIDE.md) · [CLI 参考](docs/CLI-USAGE.md)
- [存储、配置与备份](docs/STORAGE-LAYOUT_ZH.md)
- [发布流程](docs/RELEASE_ZH.md) · [开发指南](docs/DEVELOPMENT_ZH.md)
- [文档索引](docs/README.md) · [English getting-started](docs/getting_started_en.md)

## 参与开发

欢迎提交 Issue 和 Pull Request。参与前请阅读[开发约定](docs/development_conventions.md)。
