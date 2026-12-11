# Release publication Specification

## Purpose

使新公开仓库中的 Linux 版本发布可复现且可核对。首个公开快照使用无旧 Git 历史的干净初始提交，并在推送前完成文件内容隐私检查；标签、包版本、校验资产、发布说明和 stable/prerelease 状态保持一致。

## Requirements

### Requirement: Release tag and package versions agree
发布流程 SHALL 验证 tag、包版本、变更日志版本和 bootstrap 固定 tag 一致后才生成或上传资产。首个稳定发布 SHALL 使用 `v1.0.0`，后续版本遵循语义化版本；已有 tag SHALL NOT 被移动。

#### Scenario: First stable release
- **WHEN** 仓库创建 `v1.0.0` 发布
- **THEN** 包版本为 `1.0.0`，存在对应变更日志条目，bootstrap pin 为 `v1.0.0`，任一不一致都会在上传前失败

#### Scenario: Version mismatch
- **WHEN** tag 与包版本、变更日志或 bootstrap pin 不一致
- **THEN** workflow 在创建 GitHub Release 或上传任何资产前失败并指出不一致项

### Requirement: Release channel metadata is accurate
发布流程 SHALL 从 tag 确定稳定版或预发布状态，并在 GitHub Release 标记和说明中使用对应状态，不把稳定版称为 preview。

#### Scenario: Stable tag
- **WHEN** tag 不含预发布后缀
- **THEN** Release 标记为 stable，发布说明指向该版本变更日志并提供安装指南

#### Scenario: Prerelease tag
- **WHEN** tag 含 alpha、beta、rc 或其他预发布后缀
- **THEN** Release 标记为 prerelease，发布说明明确显示预发布状态

### Requirement: Linux release assets are verifiable and reachable
每个 Linux 发布 SHALL 为应用包和 bootstrap 提供带 tag 的 SHA-256 sidecar；校验失败 SHALL 阻止安装。稳定发布 SHALL 额外发布供 GitHub latest-release URL 使用的无版本资产别名与摘要，预发布版 SHALL NOT 覆盖这些别名。稳定发布所指向的公开仓库和 Release 资产 SHALL 对匿名用户可下载，且中英文入口 SHALL 指向同一仓库与版本。

#### Scenario: Download stable assets
- **WHEN** 用户从公开仓库下载稳定版资产
- **THEN** 可匿名获取包、bootstrap 与校验文件，按指南验证摘要并安装

#### Scenario: Install the newest stable version
- **WHEN** 用户使用未指定 tag 的默认安装命令
- **THEN** GitHub latest-release URL 提供最新稳定版的 bootstrap、应用包和校验文件；alpha、beta 或 rc 预发布版本不会成为默认安装目标

#### Scenario: Asset checksum mismatch
- **WHEN** 用户下载资产的摘要与 sidecar 不符
- **THEN** bootstrap 拒绝安装并保留现有包与用户数据

#### Scenario: Prerelease does not replace stable aliases
- **WHEN** workflow 发布一个 alpha、beta 或 rc tag
- **THEN** 该 Release 只包含带 tag 的资产，不改变默认 latest-stable 安装入口

### Requirement: First public repository uses an audited clean snapshot
首个公开仓库 SHALL 使用经审阅的当前源码快照创建新的根提交，不得带入旧仓库的 `.git` 数据、分支、tag 或提交历史。推送前 SHALL 检查快照文件中的凭据、真实订阅地址、个人路径、日志和其他私人材料；旧仓库 SHALL 保持私有，MIT license 与必要归属信息 SHALL 保留。

#### Scenario: Prepare the first public snapshot
- **WHEN** 维护者准备向 `She1ry/clashtui` 推送首个源码快照
- **THEN** 快照通过隐私内容检查，不含旧 Git 历史，保留许可和归属信息；旧仓库仍为私有

#### Scenario: A clean history contains private file content
- **WHEN** 新快照没有旧提交历史，但其文件中仍发现真实凭据、订阅地址、个人路径、日志或私人材料
- **THEN** 在修正快照并重新审查前禁止推送
