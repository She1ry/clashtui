# CI 与发布

Language: [English](./RELEASE.md) | [中文](./RELEASE_ZH.md)

ClashTui 从公开仓库 `She1ry/clashtui` 发布。首次源码推送使用经过审查的工作树
快照和新的 Git 根提交；私有仓库 `She1ry/mihomo-tui` 及其历史继续保持私有。
干净历史只是审查的一部分，推送前还要检查所有纳入文件的内容。

首个稳定版使用 tag `v1.0.0`。发布 workflow 完成后，可在公开的
[Releases 页面](https://github.com/She1ry/clashtui/releases)下载资产。

## 首次公开推送前

- 从审查后的工作树制作精简快照；不要复制 `.git`、旧分支、tag 或提交历史。
- 排除本地 `.agents/` 编写技能和未使用的 sing-box 旧贡献模板；保留拒绝 sing-box 输入的检查。
- 检查每个纳入文件，查找凭据、真实订阅 URL、个人路径、日志、私人配置和无关个人材料。
- 示例使用保留的 `.invalid` 域名；保留 MIT license 和必要的项目/来源归属信息。
- 确认 Git 索引中只有预期项目文件，并确认旧仓库仍为私有。

推送后，检查 `She1ry/clashtui` 从新的根提交开始，匿名访问者看到的只有审查过的快照。

## CI 检查

`.github/workflows/ci.yml` 在 Node.js 22 和 24 上运行 TypeScript 包检查，包括
`npm ci`、`npm run typecheck` 和 `npm test`。独立的打包任务构建 npm 包，在干净
prefix 安装 tarball，检查 `clashtui` 与 `clashtui-daemon`，并上传包产物。验收使用
隔离实例和模拟服务，不修改真实实例或宿主机代理。

## Tag 与版本一致性

发布 workflow 在上传前校验 tag、`packages/clashtui/package.json`、变更日志和
bootstrap 的 `PINNED_TAG`。首个稳定版使用包版本 `1.0.0` 和 tag `v1.0.0`。
带有 `-alpha.1`、`-rc.1` 等后缀的 tag 会发布为预发布版。稳定版说明不应称其为
preview。已有 tag 不得移动或强制推送。

推送 `main` 只更新源码，不会发布版本。`v*` tag 会启动发布 workflow。只有在用户
明确要求发布、且验收和隐私检查通过后，才创建或推送发布 tag。

## 发布资产

每个版本有四个带 tag 的资产：

- `clashtui-node-<tag>.tgz` 及对应 `.sha256`；
- `clashtui-bootstrap-<tag>.sh` 及对应 `.sha256`。

稳定版还会附加四个无版本别名：`clashtui-node.tgz`、
`clashtui-bootstrap.sh` 及对应 `.sha256`。预发布版不会发布或更新这些别名。
默认安装命令通过 GitHub latest-release URL 跟随最新稳定版。

bootstrap 检查 Linux、`amd64`/`arm64`、Node.js 22+、npm 和绝对安装路径，并在安装前
校验程序包摘要。tarball 包含 CLI、daemon、服务模板、包元数据和许可文件；Mihomo
核心由管理器单独下载并校验。

## 安装最新稳定版

普通用户直接运行下面这一行即可自动获取最新稳定版：

```sh
curl -fsSL https://github.com/She1ry/clashtui/releases/latest/download/clashtui-bootstrap.sh | sh
```

## 验证或固定某个版本

发布验收或需要固定版本时，等对应 tag 与资产都可见后，再下载并校验：

```bash
tag=v1.0.4
gh release download "$tag" --repo She1ry/clashtui --pattern 'clashtui-*'
sha256sum -c "clashtui-bootstrap-$tag.sh.sha256"
sha256sum -c "clashtui-node-$tag.tgz.sha256"
sh "clashtui-bootstrap-$tag.sh" --from "./clashtui-node-$tag.tgz"
```

首个稳定版只有在匿名客户端无需 GitHub 登录即可访问仓库和每个发布资产、且下载
摘要匹配后，才算完成。bootstrap 也可以直接从公开 release 下载程序包。

## 从源码安装

```bash
git clone https://github.com/She1ry/clashtui.git
cd clashtui/packages/clashtui
npm ci
npm run install:linux -- --prefix "$HOME/.local"
```

首次设置、升级、回滚和服务管理见 [INSTALL-LINUX_ZH.md](./INSTALL-LINUX_ZH.md)。
程序包回滚会重装旧 tarball，不会降级实例或 YAML schema；跨 schema 升级前要准备匹配的备份。

## 本地发布检查

```bash
cd packages/clashtui
npm ci
npm run typecheck
npm test
npm pack
```

打发布 tag 前运行干净 prefix 安装和 Linux 服务模式验收。文档要区分已测试组合与
仅尽力支持的 Linux 环境。
