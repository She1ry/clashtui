# 开发指南

Language: [English](./DEVELOPMENT.md) | [中文](./DEVELOPMENT_ZH.md)

当前实现位于 `packages/clashtui/`，使用 TypeScript、Node.js 和 npm。Rust
实现仅保留为历史记录，不参与构建。产品范围是 Linux 上的 Mihomo 托管实例。
退役的直接写入格式不会被读取；已有托管 v2 实例可在用户 YAML 不存在时导出。

## 环境与结构

- Node.js 22 或更高版本及 npm。
- 发布包面向 Linux `amd64` 和 `arm64`。systemd/OpenRC 使用原生服务；其他
  环境由外部启动入口运行前台 supervisor。验收矩阵之外的组合按尽力支持处理。
- 主要模块：`src/daemon/` 管理后台与 IPC；`src/application/` 管理状态、候选、
  发布与恢复；`src/config/` 管理实例、状态和用户 YAML；`src/service/` 与
  `src/core/` 管理服务和经过校验的 Mihomo 核心；`src/setup/` 实现只读预检和向导；
  `src/cli/`、`src/tui/` 通过 daemon 执行业务操作。
- daemon 依赖图不能导入 Ink 或 React。

## 构建与验收命令

```bash
cd packages/clashtui
npm ci
npm run typecheck
npm test
npm run accept
npm run measure
npm pack
```

`npm test` 包含 CLI/TUI/daemon、setup、bootstrap、发布资产和文档命令检查，
并运行隔离的终端测试。测试使用临时配置目录、模拟核心/控制器/服务管理器和
loopback 端点；禁止连接真实 Mihomo、用户实例或公共代理。不要无声重生成视觉
基线；按仓库 `AGENTS.md` 的指定命令和用户决定操作。

## 设计契约

- [托管实例与状态模型](./V2-DATA-MODEL.md)
- [存储、用户 YAML 与备份](./STORAGE-LAYOUT.md)
- [daemon IPC](./DAEMON-PROTOCOL.md)
- [profile 与覆盖规则](./PROFILE-FORMATS.md)
- [CLI 参考](./CLI-USAGE.md) · [TUI 指南](./TUI-GUIDE.md)
- [诊断定义](./DIAGNOSTICS.md)
- [依赖边界](./DEPENDENCIES.md)
- [开发约定](./development_conventions.md)
- [PITFALLS.md](./PITFALLS.md)：必读的历史缺陷与验证规则
- [AGENTS.md](../AGENTS.md)：仓库工作规则

发布过程和版本对齐见 [RELEASE.md](./RELEASE.md)。稳定发布前必须在新公开仓库中
完成内容隐私检查、架构/服务模式验收和匿名资产下载验证。
