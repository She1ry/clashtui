# Spec Delta

## ADDED Requirements

### Requirement: First-run Mihomo releases can use a configured GitHub mirror
首次设置 SHALL 使用 `CLASHTUI_GITHUB_MIRROR_BASE` 指定的 GitHub 反代基地址读取 Mihomo 发布信息并下载核心资产；未设置时 SHALL 使用官方 GitHub 地址。核心安装仍 SHALL 校验发布摘要、可执行版本身份和候选配置。

#### Scenario: Default release API
- **WHEN** 用户未设置 `CLASHTUI_GITHUB_MIRROR_BASE`
- **THEN** 首次设置从官方 GitHub API 读取发布信息并从发布资产地址下载核心

#### Scenario: GitHub mirror provides release metadata and core asset
- **WHEN** 用户将 `CLASHTUI_GITHUB_MIRROR_BASE` 设为可用的 HTTPS GitHub 反代基地址
- **THEN** 首次设置通过该反代读取发布信息并下载核心资产，核对返回的 SHA-256 和可执行版本身份后再安装
