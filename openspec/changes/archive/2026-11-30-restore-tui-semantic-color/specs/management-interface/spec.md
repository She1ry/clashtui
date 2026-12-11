# Spec Delta

## MODIFIED Requirements

### Requirement: Portable default visual language
默认界面 SHALL 使用英文产品文案并继承终端背景。品牌与分区 SHALL 使用蓝紫语义，焦点 SHALL 使用青色，当前生效选择 SHALL 使用蓝色，成功/处理中或警告/失败 SHALL 分别使用绿/黄/红并带文字或普通字符标记；上传与下载 SHALL 使用稳定且不同的颜色。上述语义颜色 SHALL 实际作用于文本内容本身以及边框和焦点框；仅边框着色而不改变正文、数值与状态文字的前景颜色 SHALL 不算满足本需求。界面 SHALL 在基础 ANSI、无色和普通字体环境保留含义，不要求鼠标、Nerd Font 或 TrueColor。用于人工验收的渲染预览 SHALL 保留实际渲染的前景颜色，无色或仅灰度的预览 SHALL 不能作为满足本需求的证据；验收基线 SHALL 覆盖全部七个主页面。

#### Scenario: Desktop SSH with basic colors
- **WHEN** 用户通过仅支持基础 ANSI 色的桌面 SSH 终端打开 TUI
- **THEN** 品牌、焦点、当前选择、状态和上传/下载仍可区分，布局不依赖不可用的装饰字形

#### Scenario: No-color fallback
- **WHEN** `NO_COLOR` 生效或终端不提供颜色
- **THEN** 所有状态、焦点、当前选择和禁用原因仍可由英文标签、普通字符和位置识别，且不输出任何彩色前景序列

#### Scenario: Semantic roles reach text content
- **WHEN** 用户在支持颜色的终端查看任一主页面
- **THEN** 分区标题、焦点、当前生效选择、成功、警告、错误以及上传与下载的**文字本身**呈现各自的语义颜色，而不只是其所在的边框或焦点框着色

#### Scenario: Unapplied palette is a defect, not a style
- **WHEN** 界面声明了语义角色但某角色的前景颜色未出现在渲染帧的文本上
- **THEN** 该状态判定为配色未生效的缺陷，并因无法满足本需求而阻塞验收，不得以"刻意的单色设计"解释

#### Scenario: Review evidence preserves color
- **WHEN** 维护者生成人工验收预览
- **THEN** 预览产物保留每个文本片段实际渲染的前景颜色，使审核者能在产物上分辨语义角色；单色预览不得作为颜色相关的验收证据

#### Scenario: Acceptance covers every main page
- **WHEN** 视觉验收基线生成完成
- **THEN** Overview、Proxies、Profiles、Connections、Logs、Activity、System 七页均在支持的尺寸档位上具有保留颜色的预览，且每页至少一个彩色帧包含语义颜色
