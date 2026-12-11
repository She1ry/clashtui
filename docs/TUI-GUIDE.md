# TUI guide

> **Scope:** Mihomo on Linux, opened against a **managed instance**. `clashtui`
> with no subcommand starts the daemon-backed daily console; there is no
> config-root TUI, no template pane, no database and no sing-box path.

## Entry

The TUI needs a managed instance, selected with `--instance=<DIR>` or
`CLASHTUI_INSTANCE`. With none selected and no managed default, the first run
opens the guided setup instead — it changes nothing until the reviewed plan is
confirmed.

`src/tui/app/run.ts` reads the instance record and the runtime control token,
completes the IPC handshake **before** the first frame (a mismatched daemon is
rejected rather than half-rendered), then renders `ProductionApp`
(`src/tui/app/app.ts`): `AppFrame` + `FocusController` + `ActionRegistry`.
Everything the shell shows or changes goes through the daemon; it never imports
the controller, a state writer or a lock implementation. When the manager is not
running, the entry names `daemon start` for a systemd/OpenRC instance or
`service run` for an external instance instead of failing inside the renderer.

`src/tui/v2/*` (the earlier `V2App` shell) is still exported for the migration
tests; it is not what `clashtui` runs.

### Pages and keys

| 键 | 页面 | 页面内容与动作 |
| --- | --- | --- |
| `1` | 总览 | 后台、内核、模式、出口（IP/地区/检测时间）、流量与样本时间、额度、当前节点、提醒、最近活动；每 5 秒本地采样一次 |
| `2` | 节点 | `j/k` 移动，`Enter` 选择并提交，`t` 组测速（进入页面自动测当前组一次），`/` 过滤，`o` 排序，`]` 切组 |
| `3` | 配置 | `Enter` 在紧凑布局打开详情，`u` 使用（先读影响计划），`a` 添加订阅，`e` 编辑刷新计划，`f` 刷新，`i`/`s`/`d`/`v`/`F` 覆写，`X` 删除 |
| `4` | 连接 | `j/k` 移动，`Enter` 详情，`x` 关闭当前连接（直接执行），`X` 关闭全部（先确认，默认取消），`/` 过滤；每 60 秒刷新并保留选中连接 |
| `5` | 日志 | `空格` 暂停/恢复跟随，`j/k` 滚动（向上即暂停并保留视口），`/` 过滤，`l` 级别，`c` 只清本地视图；跟随时每 5 秒读取 |
| `6` | 活动 | `j/k` 移动，`Enter` 详情，`f` 切换过滤，`n`/`p` 翻页（游标分页，显示「第 N 页 · 共 M 条」），`c` 取消运行中任务（先确认） |
| `7` | 系统 | `m` 模式（立即），`Enter` 保存设置（显式），`R` 重启内核，`X` 停止内核，`U` 更新，`B` 回滚（危险操作均先确认，默认焦点在取消） |

### Breaking shortcut changes (redesign, task 4.8)

- **Page numbers changed**: `2` is now **Proxies** and `3` is **Profiles**
  (previously `2` = Profiles, `3` = Proxies). Rail, top navigation, the
  60×18 navigation selector and the number keys all read one table
  (`SHELL_VIEWS` / `VIEW_KEYS`), so they cannot disagree.
- **No hidden letter shortcuts**: every accelerator belongs to an action in the
  one table (`src/tui/app/actions.ts`), and every action is reachable from a
  visible control — the action bar, its `更多` menu, or both. `Ctrl+K` search
  runs the same action by name when the operator cannot recall the key. The
  exact mapping is the table below; the docs test compares it with the registry
  so a renamed key cannot drift out of the guide.
- Unchanged: `1`–`7` routing, `j`/`k`, `Enter`, `Esc`, `Tab`, `?`, `q`,
  `Ctrl+K`, `r`, `/`, `o`, `t`, `e`, `l`, `c`, `X`, `[`/`]`, `f`, `d`, `m`.

### Daily paths in the redesigned shell

The production entry now renders `ProductionApp` (`src/tui/app/app.ts`):
`AppFrame` + `FocusController` + `ActionRegistry`. The previous shell stays
exported for the migration tests but is no longer what `clashtui` runs.

- **Regions**: `Tab`/`Shift+Tab` cycle navigation → content → actions. `j`/`k`
  or the arrows move inside the focused region; `Enter` activates the focused
  control; `Esc` closes a dialog or returns from a compact detail.
- **Overview**: `e` check exit IP, `p` open Proxies, `f` refresh the active
  profile, `S` switch profile (opens Profiles on the plan). The status strip
  shows daemon, health, core, mode, profile and node.
- **Proxies**: entering the page starts **one** bounded round for the group
  selected on entry (`Testing current group`). Browsing, scrolling, filtering
  and switching groups never start another round; `t` runs a manual round,
  `Enter` selects the focused node, `/` filters, `o` sorts, `]` switches group.
  A probe result is never applied as a node selection, and a late result stays
  with the profile/generation it started on.
- **Profiles**: the detail shows state, quota/refresh, activation plan and the
  schedule draft. `e` edits the refresh interval (300–604800 s) into an
  unsaved draft and focuses Save; only `Enter` on Save commits it. A local
  `file` profile cannot be scheduled (it is not refreshable) and says so.
  `u` reads the plan first: a proven reload runs immediately,
  `restart`/`unknown`/`pending_start` open a confirmation whose default focus is
  **Cancel**; `Enter` on Save is the only path that submits the schedule; `X`
  removes a profile only after a confirmation. Overrides: `i` imports a local
  script as a managed asset (read once, stored by the daemon), `s` binds an
  asset id, `d` disables the binding without deleting the asset, `v` asks the
  daemon for a preview shown in a bounded detail dialog. The preview dialog
  prints the candidate counts, whether the script ran in staging, whether the
  core accepted the candidate (`core check: passed`, `passed (script not run)`
  when the bound script was skipped, or `not run`), and whether it is therefore
  fully validated; `v` never executes the bound script, so a script-bound
  profile reports `script: not executed` with `fully validated: no` until you
  run `clashtui override preview --run-script`. `F` toggles following the
  imported source file: while it is on, the card shows
  `follow: <path> (in sync|changed|unreadable)` and the next generation re-reads
  that file, committing the new managed copy only if it validates and publishes.
  `Esc` never saves.
- **Connections** (`4`): `Enter` detail, `/` filter, `x` close one,
  `X` close all (confirm; Cancel focused).
- **Logs** (`5`): `space` pause/follow, `j`/`k` scroll while paused, `/` filter,
  `c` clear the local view only (daemon history kept), `l` level.
- **Activity** (`6`): `f` cycle state filter, `Enter` detail (scroll with
  `j`/`k`, `c` copy — OSC 52, best effort), `c` cancel only a running
  operation; a terminal state is never replaced by a success notice.
- **System** (`7`): `m` cycle mode (immediate), `Enter` Save settings
  (explicit), `R` restart core, `X` stop core, `U` update, `B` roll back — all
  confirmations open with Cancel focused.
- **Risk tiers**: `immediate` (node/mode/refresh/exit-IP), `impact-aware`
  (profile switch: confirm when ports/TUN/restart are affected), `destructive`
  (remove profile, close all connections, service/core actions) and
  `explicit-save` (schedule/settings drafts) are decided by one function,
  `decideRisk`, and rendered by the same `ActionRegistry` entry as the button,
  the footer, the help list and the command search.

### 更多菜单与动作一致性

三个已改造页面（总览 / 节点 / 配置）的动作栏只显示**排得下**的动作，其余进入一个
可聚焦的 `更多 N` 控件：`j/k`（或方向键）把光标移到它，`Enter` 打开，菜单里
`j/k` 移动、`Enter` 执行、`Esc` 关闭并把焦点还给 `更多`。菜单列出的是动作栏
隐藏的那部分，带禁用原因；菜单打开时所有页面按键都被吞掉，只有 `Esc`/`q`/`Enter`
生效。因此主入口（按钮）、`更多` 菜单、加速键、命令搜索是同一动作的四个入口，
不是四份定义。

### 语言（中文默认）

- 产品文案默认中文：页面名、分区标题、字段标签、状态词、动作标签、确认与错误说明。
- 以下内容保持原文：命令、按键、标识符（`profileId`、`generationId`、修订号）、
  日志、后台返回的原始错误文本（URL 会被替换成 `<url>`，凭据替换成
  `<credentials>`），以及类型名、配置键。
- 数值与单位使用同一格式化函数（`rate`、`bytes`、`clock`、`percent`），
  不同页面不会给出两种写法。
- 英文界面不再作为默认入口；七个主页面现在都使用中文产品文案，技术术语
  （`Rule`、`TUN`、`revision`、`GiB`）与后台原始错误保持原文。

### 动作表（与注册表逐行一致）

`test/tui-docs-actions.test.mjs` 解析下面这段表，和 `src/tui/app/actions.ts`
的 `ACTION_SPECS`、`actionLabel()` 逐行比对：键、页面归属、中文标签、风险等级
任何一项漂移都会让文档测试失败。

<!-- action-table:begin -->
| id | 页面 | 键 | 中文标签 | 英文标签 | 风险 |
| --- | --- | --- | --- | --- | --- |
| `overview.check-exit` | overview | e | 检测出口 | Check exit IP | `immediate` |
| `overview.open-proxies` | overview | p | 打开节点 | Open Proxies | `immediate` |
| `overview.refresh` | overview | f | 刷新配置 | Refresh profile | `immediate` |
| `overview.switch` | overview | S | 切换配置 | Switch profile | `impact-aware` |
| `proxies.test-group` | proxies | t | 组测速 | Test current group | `immediate` |
| `proxies.select-node` | proxies | Enter | 选择 | Select node | `immediate` |
| `proxies.filter` | proxies | / | 过滤 | Filter nodes | `immediate` |
| `proxies.next-group` | proxies | ] | 下一个组 | Next group | `immediate` |
| `proxies.sort` | proxies | o | 排序 | Sort nodes | `immediate` |
| `profile.use` | profiles | u | 使用此配置 | Use profile | `impact-aware` |
| `profile.add-subscription` | profiles | a | 添加订阅 | Add subscription | `immediate` |
| `profile.schedule.edit` | profiles | e | 编辑计划 | Edit interval | `explicit-save` |
| `profile.save` | profiles | Enter | 保存计划 | Save schedule | `explicit-save` |
| `profile.refresh` | profiles | f | 刷新配置 | Refresh profile | `immediate` |
| `profile.override.import` | profiles | i | 导入脚本 | Import script | `immediate` |
| `profile.override.bind` | profiles | s | 绑定资产 | Bind asset | `immediate` |
| `profile.override.disable` | profiles | d | 停用覆写 | Disable override | `immediate` |
| `profile.override.preview` | profiles | v | 预览覆写 | Preview override | `immediate` |
| `profile.override.follow` | profiles | F | 跟随源文件 | Toggle source follow | `immediate` |
| `profile.remove` | profiles | X | 删除配置 | Remove profile | `destructive` |
| `connections.detail` | connections | Enter | 详情 | Connection detail | `immediate` |
| `connections.filter` | connections | / | 过滤 | Filter connections | `immediate` |
| `connections.close` | connections | x | 关闭连接 | Close connection | `immediate` |
| `connections.close-all` | connections | X | 关闭全部 | Close all | `destructive` |
| `logs.filter` | logs | / | 过滤 | Filter logs | `immediate` |
| `logs.pause` | logs | Space | 暂停 / 跟随 | Pause / follow | `immediate` |
| `logs.clear` | logs | c | 清空视图 | Clear view | `immediate` |
| `logs.level` | logs | l | 日志级别 | Log level | `immediate` |
| `activity.filter` | activity | f | 过滤 | Filter operations | `immediate` |
| `activity.detail` | activity | Enter | 详情 | Operation detail | `immediate` |
| `activity.cancel` | activity | c | 取消任务 | Cancel operation | `destructive` |
| `activity.next-page` | activity | n | 更早记录 | Older operations | `immediate` |
| `activity.prev-page` | activity | p | 较新记录 | Newer operations | `immediate` |
| `system.mode` | system | m | 切换模式 | Switch mode | `immediate` |
| `system.save` | system | Enter | 保存设置 | Save settings | `explicit-save` |
| `system.restart` | system | R | 重启内核 | Restart core | `destructive` |
| `system.stop` | system | X | 停止内核 | Stop core | `destructive` |
| `system.update` | system | U | 更新内核 | Update core | `destructive` |
| `system.rollback` | system | B | 回滚内核 | Roll back core | `destructive` |
| `global.refresh` | 全部 | r | 刷新 | Refresh | `immediate` |
| `global.help` | 全部 | ? | 帮助 | Help | `immediate` |
| `global.commands` | 全部 | C-k | 命令搜索 | Commands | `immediate` |
| `global.quit` | 全部 | q | 退出 | Quit | `immediate` |
<!-- action-table:end -->

`r` refreshes read models, `Ctrl+K` opens command search, `?` opens help and
`q` exits. Input overlays own their keys until Enter or Esc; a failed action
keeps the last good snapshot and shows the daemon error in the feedback line.
Help, command search and detail overlays render a bounded window and scroll
with `j`/`k` (or the arrow keys); only `Esc`/`q` closes them.

Every key is resolved from the same action table the palette lists, so a
shortcut and its search entry cannot drift apart, and a disabled action says
why in the feedback line.

The shell owns the screen height: the page body gets the rows left after the
header, navigation, status and a three-row footer (notice, action bar, hint).
Navigation and footer lines truncate rather than wrap, so no layout scrolls the
terminal. Task feedback shows the running action with its elapsed time, and
cancelling an operation works while another action is still running.

Connections and logs are read through the manager: the manager owns the
controller secret and exposes bounded snapshots. Node testing is explicit and
does not run while browsing.

### Where status comes from, and what "not reported" means

The manager's read-only status (`GET /v1/status`, capability `core-status.v1`)
is the single source for the running core: `core.state` and `core.version`. The
activation plan describes the *impact* of a switch and is never used as the
status source; it only fills `core.state` for a daemon too old to report one.

Three different statements are rendered differently, and they are not
interchangeable:

| what happened | what you read |
| --- | --- |
| the value is known | the value, e.g. `core: running v1.19.29` |
| the first status read has not landed yet | `checking…` (never `unknown` / `none`) |
| the daemon could not obtain it | `not reported`, e.g. `version: not reported` |
| the daemon reports uncertainty | `unknown` |

The manager bounds its controller read (1.5 s, memoized for 5 s) and the server
bounds the whole probe (2 s), so status stays answerable when the controller is
unreachable; an unavailable version costs only that field.

Action results are worded by their verdict. A failure shows the reason
(`verified: false`, an error code, or `state: failed`), never the action's
success copy. A change that was saved but is not in effect yet is reported as a
warning with the next step — "saved, but the running core still uses the
previous config; restart or start the core to apply it" — instead of as a
failure.

## Theme

`<instance-root>/theme.yaml` is optional. When it exists it is loaded at TUI
start and its sections override the built-in palette; a missing file, an
unreadable YAML document, an old-format file (`tab`, `bars`, `connection_tab`,
`profile_tab`, `browser`) or a non-mapping document falls back to the built-in
theme instead of failing the TUI. `file` always uses the built-in palette.
Design tokens and their names are documented in
[UI-CONVENTIONS.md](./UI-CONVENTIONS.md).

## Terminal lifecycle

`src/tui/terminal.ts` owns alternate-screen entry, Ink `cleanup()`, cursor
show/leave on normal exit, SIGINT `130`/SIGTERM `143`, `process.on('exit')`,
idempotent restoration and listener cleanup. A render failure restores and
disposes the lifecycle before the error propagates, so the shell never leaves
the alternate screen behind.

## Tests

- `test/tui-docs-actions.test.mjs`: this guide's action table against the
  shipped registry, and every key named on a page row.
- `test/tui-lifecycle.test.mjs` + `test/tui-pty.py`: PTY lifecycle — the
  managed entry enters the alternate screen, paints a first frame and repaints
  after resize; `q` exits 0; SIGTERM exits 143; every exit restores the
  alternate screen, the cursor and the terminal modes.
- `test/tui-production.test.mjs`, `test/tui-production-daily.test.mjs`,
  `test/tui-v2.test.mjs`, `test/tui-v2-regressions.test.mjs`: the shipped shell
  and its workflows over a fake IPC client.
- `test/tui-page-frames.test.mjs`, `test/tui-previews.test.mjs`,
  `test/tui-daily-previews.test.mjs`, `test/tui-baseline.test.mjs`: real Ink
  renders at fixed sizes with fixed data (no daemon, controller or public
  network).
- `test/tui-action-runtime.test.mjs`, `test/tui-risk.test.mjs`,
  `test/tui-input-matrix.test.mjs`, `test/tui-more-menu.test.mjs`,
  `test/tui-contracts.test.mjs`, `test/tui-status-truth.test.mjs`,
  `test/tui-outcome-feedback.test.mjs`: action invocation, risk tiers, key
  routing, the `更多` menu, status wording and outcome feedback.

Golden frames and visual baselines are never regenerated silently: they change
only through `CLASHTUI_UPDATE_GOLDEN=1 node --test <file>`.

## v2 IPC workflows

- Profiles: list/detail show `applied`, `saved · needs restart`,
  `saved · core stopped`, `unsaved` and recovery states as text. Schedule edits
  are drafts until Save; validation is 300..604800 seconds.
- Scripts: import keeps a draft; Preview is explicit and `run-script` warns that
  the script is executed; Apply is the only step that changes the binding.
  Closing the modal keeps the draft; a failed apply keeps the previous binding.
- Nodes: loading never probes. Test is explicit, results show `timeout`/`error`
  with no `0 ms`, focus is kept by node key across sorting, results from an
  older generation are marked stale, and selection is a separate action.
- Activity: bounded list (100), stage/elapsed/error per operation, cancel is
  explicit; closing the detail never cancels, and offline keeps the last
  snapshot.
- Actions: buttons, shortcuts and Ctrl+K search share `ActionRegistry.invoke`;
  search is pure. Disabled actions show their reason. Modal/search input is
  consumed and Esc restores the prior focus.
- Render baselines live in `test/tui-v2.test.mjs` and render the actual Ink
  components at 120×36, 80×24 and 60×18 with fixed data (no daemon, controller
  or public network).

### PTY acceptance

The v2 shell has a fixed-data PTY fixture at `test/fixtures/v2-tui-fixture.mjs`.
`test/tui-pty.py` verifies the three layouts, dynamic focus, modal drafts,
shortcuts/search, endpoint loss and recovery, SIGINT/SIGTERM and terminal
restoration. The fixture uses a per-run loopback endpoint and fixed data; no
production file, daemon socket or controller is touched.
