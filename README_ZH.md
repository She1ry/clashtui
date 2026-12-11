# ClashTui

**在 Linux 终端里管理 Mihomo。** 添加配置、切换代理节点、查看连接和日志，也可以管理 Mihomo 核心。

Language: [English](./README.md) | [中文](./README_ZH.md)

## 安装

需要 Linux（`amd64` 或 `arm64`）、Node.js 22 或更高版本和 npm。在终端复制并运行这一行：

```sh
curl -fsSL https://github.com/She1ry/clashtui/releases/latest/download/clashtui-bootstrap.sh | sh
```

安装器会自动下载并校验最新稳定版，安装后打开首次设置。你不需要选择版本，也不用手动下载其他文件。以后运行下面的命令即可打开：

```sh
$HOME/.local/bin/clashtui
```

## 可以做什么

- **管理配置：** 添加 Mihomo 订阅或本地 YAML 文件，刷新并切换配置。
- **切换节点：** 浏览代理组、选择节点并检查连接。
- **查看运行情况：** 查看 Mihomo 状态、活动连接和日志。
- **维护核心：** 启动、停止或更新 Mihomo，也可以回滚到上一个版本。

![ClashTui 总览界面](docs/ui-previews/optimize-tui-daily-experience/daily-overview-120x36-normal.png)

## 常用命令

把 `$HOME/.local/bin` 加入 `PATH` 后，也可以在命令行使用：

```sh
clashtui status
clashtui profile list
clashtui doctor
```

在界面中按 `?` 查看帮助，按 `q` 退出。按 `3`、再按 `a` 添加订阅；选中配置后按 `u` 使用它。按 `2` 可以选择代理节点。

## 使用前了解

- ClashTui 用于在 Linux 上管理 Mihomo，不提供订阅或代理节点。
- ClashTui 不会修改系统代理设置。
- 再次运行安装命令即可更新 ClashTui；你的配置和实例数据会保留在用户目录中。

## 更多说明

- [图文入门指南](docs/getting_started_zh.md)
- [安装与故障排查](docs/INSTALL-LINUX_ZH.md)
- [终端界面按键说明](docs/TUI-GUIDE.md) · [命令行参考](docs/CLI-USAGE.md)
- [配置与备份](docs/STORAGE-LAYOUT_ZH.md)
- [更新记录](CHANGELOG.md)

## 参与开发

欢迎提交 Issue 和 Pull Request。参与开发前请阅读[开发指南](docs/DEVELOPMENT_ZH.md)。
