# Historical extensions: Rust-era direct-write runtime

> **Historical document.** This page describes the retired direct-write
> implementation and does not apply to current releases. For the managed
> Mihomo extension model, see [EXTENSION-HOOKS.md](./EXTENSION-HOOKS.md).

The Rust-era fork added these features to the original Rust implementation:

1. a **transactional config deploy** (always on for Mihomo, no opt-in needed),
2. an **optional external JS override hook** (OFF by default),
3. an **optional declarative mixin** + a **summary-only last-applied record**
   (OFF by default), composed as extra stages in the same `prepare_and_apply`,
4. `examples/mihomo-cli`, an optional portable user-side helper script (a
   repository example, not part of the released npm package).

There is no new TUI page, no plugin system, no chain-proxy UI, and no new
global mutable `CONFIG` state. User-side files live under the config dir,
outside the source tree — the whole `extensions/` directory can be copied to
another host / another upstream build without rebuilding anything.

## 0. Where user files live

```
<config-dir>/                       # default ~/.config/clashtui (or --config-dir / CLASHTUI_CONFIG_DIR / portable data/)
  config.yaml
  mihomo/
    core_override_config.yaml      # native upstream top-level override (unchanged)
    profiles/*.yaml
  extensions/
    extensions.toml                # sidecar settings for the Rust-era fork
    override.mjs                   # optional user script for the Rust-era fork (example only)
    mixin.yaml                     # optional declarative post-processing
    mihomo-cli                     # portable everyday helper (from examples/mihomo-cli)
    last-applied.yaml              # summary only (status/counts, no config values)
```

Nothing under `extensions/` is committed to Git. Copy the templates from
`examples/`:

```bash
mkdir -p ~/.config/clashtui/extensions ~/.local/bin
cp examples/extensions.toml ~/.config/clashtui/extensions/extensions.toml
cp examples/override.mjs     ~/.config/clashtui/extensions/override.mjs
cp examples/mihomo-cli       ~/.config/clashtui/extensions/mihomo-cli
chmod +x ~/.config/clashtui/extensions/mihomo-cli
ln -sfn ~/.config/clashtui/extensions/mihomo-cli ~/.local/bin/mihomo-cli
# ~/.local/bin must be in PATH
```

## 1. `extensions.toml`

```toml
[script_override]
enabled = false                 # default: OFF
runtime = "node"                # "node" (PATH) or an absolute path to node
script = "~/.config/clashtui/extensions/override.mjs"
timeout_ms = 5000               # 1..120000
max_output_bytes = 4194304      # 4 MiB default; 1..67108864
```

| Field | Meaning / validation |
|---|---|
| `enabled` | When `false` (or file absent), **no Node.js is required**, no script is read, output is upstream-equivalent. |
| `runtime` | Only the literal `node` or an **absolute path**. Relative paths, arbitrary command strings and shell expressions are rejected. No `sh -c` is ever used. |
| `script` | `~` resolves against `$HOME`; relative paths resolve against `<config-dir>`; absolute paths are used as-is. Must exist and be readable when enabled. |
| `timeout_ms` | Bounded 1..120000. On timeout the child is killed **and reaped**. |
| `max_output_bytes` | Bounded 1..64 MiB. Caps both the JSON **input** and the script **stdout**. Prevents memory blow-up on large subscriptions. |
| stderr | Hard-capped at 64 KiB; exceeding it fails the apply (diagnostics must be bounded). |
| unknown keys | Rejected with a parse error (`deny_unknown_fields`) so typos like `enable = true` fail loudly instead of silently disabling the hook. |

Path resolution uses `Command::new(program).arg(script_path)` — separate argv
elements, **never** shell string concatenation.

## 2. Execution order (immutable)

Every Mihomo config application goes through **one** entry point,
`extensions::prepare_and_apply`, wired into
`src/functions/file/profile.rs::select()`. This covers:

- TUI profile selection,
- CLI `clashtui profile select -n <name>`,
- `update_profile` re-applying the current profile after a subscription update.

Order:

```
raw URL/File/Template Profile (upstream logic)
  -> upstream core_override_config.yaml TOP-LEVEL key replacement (unchanged semantics)
  -> strip `clashtui` metadata
  -> [if enabled] JS override hook  (receives FULL candidate, returns FULL config)
  -> [if enabled] declarative mixin  (last word on the final config)
  -> strict JSON/YAML schema validation
  -> serialize candidate YAML to a PRIVATE temp file in the target's directory
  -> `mihomo -t -d <config_dir> -f <temp>`  (bounded timeout, real exit code)
  -> backup + atomic rename
  -> PUT /configs?force=true (reload) + bounded /version + /configs health check
  -> on ANY failure: restore backup, re-load old config, keep backup, report a
     precise status (never "rollback succeeded" when runtime is unknown)
  -> while STILL holding the config lock: db::set_current(profile)
  -> while still holding the lock: summary-only record -> extensions/last-applied.yaml
```

The same `<live-config>.lock` is taken **before** the candidate is prepared and
held through the DB write, so two selects cannot leave the live file and the DB
pointing at different profiles. TUN / hook changes in `mihomo-cli` use the same
lock and hand it to the clashtui child via the documented
`CLASHTUI_LOCK_HELD` / `CLASHTUI_LOCK_PATH` protocol (the child must not
re-lock its own parent). Unix lock files are never deleted; the PID inside them
is diagnostic only.

Result statuses (also written to `last-applied.yaml`):

| Status | Meaning |
|---|---|
| `applied_confirmed` | deploy + reload OK, `/configs` comparable fields matched |
| `applied_unconfirmed` | deploy + reload OK, no independent field match was possible |
| `failed_unchanged` | candidate never became live; disk/runtime/DB untouched |
| `failed_disk_restored_runtime_unknown` | old file restored and reloaded, full runtime equality cannot be proven |
| `failed_recovery_required` | recovery incomplete; manual action may be needed |

If the live file changes while a candidate is being prepared (a writer that
ignores the lock), the apply is refused instead of overwriting unknown changes.
This is best-effort detection, not a guarantee against external programs.

If the hook is off, no YAML→JSON→YAML round trip happens: the original
`serde_yml::Mapping` is serialized exactly as upstream does (byte-for-byte
semantics preserved, including key order). The strict conversion limits below
apply **only** while the hook is enabled.

The blocking process/HTTP work runs on `tokio::task::spawn_blocking`, so the
TUI render thread is not blocked.

### Declarative mixin & snapshot (both optional)

`mixin.yaml` is a pure L2 stage over the final candidate; it supports
`prepend-rules`, `append-rules`, `set`, `fill-if-absent` and `inject-node`
(unknown keys are a hard error). A missing file is a no-op. See
`examples/mixin.yaml`. It is OFF by default in `extensions.toml`.

After an apply the plugin writes a **summary only** to
`extensions/last-applied.yaml`: time, optional profile name, status, the limited
`/configs` confirmation and non-sensitive counts (proxies / groups / rules /
providers). It deliberately stores **no config values**, node servers,
credentials or subscription URLs, so a fixed key blacklist cannot leak unknown
fields. The file is created `0600` and replaced atomically. Writing it is
best-effort and never fails an already-successful deploy.

`config.yaml.bak` next to the live config is a **full private backup** (created
`0600`), not a redacted summary; do not publish or attach it to bug reports.

`[snapshot] enabled = false` disables the record; `include_profile = false`
omits the profile name on shared hosts. An older full-config snapshot from a
previous version is **not deleted**: the first write logs a warning with its
path so you can review and remove it manually.

## 3. Script I/O protocol v1

**stdin** (one UTF-8 JSON object):

```json
{
  "schemaVersion": 1,
  "profile": { "name": "example-profile" },
  "config": { "mixed-port": 7890, "proxy-groups": [], "rules": [] }
}
```

**stdout** (exactly ONE UTF-8 JSON object, nothing else):

```json
{ "schemaVersion": 1, "config": { "mixed-port": 7890, "proxy-groups": [], "rules": [] } }
```

Rules:

- Full config in, full config out — **not** a JSON Patch, no implicit merge.
- `schemaVersion` MUST be the **number** `1` (string `"1"`, `2`, missing → error).
- `config` MUST be a JSON object (array/null/scalar → error).
- stdout is data only. Logs/diagnostics go to **stderr**. Trailing text,
  mixed-in `console.log` output, multiple objects, empty output, invalid UTF-8
  and malformed JSON are all rejected.
- Exit code must be 0. A non-zero exit, timeout, or over-limit output aborts
  **before anything is written** to the live config.
- Error messages contain a bounded stderr excerpt (max 800 chars) and **never**
  echo the input config (which may hold subscription tokens / secrets).

### Strict YAML → JSON conversion (hook ON only)

`serde_yml::Mapping` is converted to a JSON-compatible model with explicit
rejection rather than silent data loss:

- mapping keys must be strings (non-string keys → hard error),
- YAML tags (`!Tag`, `Value::Tagged`) → hard error,
- numbers are mapped through `i64` / `u64` / `f64`; non-finite floats → error.

This is a documented limitation of the JSON-based v1 protocol. A future
`schemaVersion = 2` may change it, but v1 behaviour will not change silently.

## 4. Transactional deploy (FR-03)

| Step | Guarantee |
|---|---|
| Cross-process lock | `flock(LOCK_EX\|LOCK_NB)` on `<target>.lock` (Unix) / create-dir lock (Windows), 30 s timeout. TUI + CLI applies are serialized. |
| Old state | Old bytes + permission mode are read first. First install (no old file) is supported. Symlinked config paths are resolved before writing. |
| Temp file | `.clashtui-candidate-<pid>-<rand>.yaml`, `0o600`, created with `create_new` in the **same directory / filesystem** as the target, `fsync`ed. |
| Pre-check | `mihomo -t` is run on the temp file using the **real** `-d <config_dir>` so relative provider/rule paths resolve exactly as in production. 30 s timeout, full exit code + stdout/stderr summary. |
| Commit | Old config copied to `<target>.bak` → `rename()` (atomic on Unix) with the old permission mode → parent dir `fsync`. Never `File::create(target)` truncation. |
| Reload + health | `PUT /configs?force=true`, then bounded polling (≤6 s) of `/version` and `/configs`. A best-effort fingerprint (`mode`, `mixed-port`, `port`, `socks-port`) is compared with `/configs` to confirm the switch actually took effect. |
| Honest reporting | If the switch cannot be independently confirmed, it is logged as **"未能确认"** / "not confirmed" — the code never claims "verification complete". |
| Rollback | If write / reload / health fails: restore the backup, best-effort reload of the old config, keep `<target>.bak`, report a clear error. If rollback itself fails, a **DOUBLE FAILURE** is reported with the backup path for manual recovery. |
| Persistence | `db::set_current` happens **only after** a fully successful deploy, so the DB never claims a config that was rolled back. |

The `.bak` file (one, deterministic) is intentionally kept after success as a
rollback point; transient candidate temp files and the lock are cleaned up.

### Known limits / platform notes

- The enhanced file semantics are Unix; Windows/macOS keep a safe fallback
  (validation still runs before writing). The primary target is a Linux VPS.
- File **owner** is not preserved (only the permission mode); the config dir
  must be writable by the user running clashtui. If it is not, the error says so
  plainly — the tool never tries `sudo sh -c` to bypass permissions.
- Network-unreachable / API-down states are reported; automatic recovery for
  *all* runtime failures is not claimed. A reload failure rolls back (see
  integration test case 7), and the backup is retained.
- No safety sandbox: the JS script has the invoking user's privileges.

## 5. Chain proxies are NOT a UI feature

Chain/front-proxy routing is achieved with **native Mihomo mechanisms** only:
`dialer-proxy`, Provider `override` / `override-expr`, or edits inside
`override.mjs` using valid Mihomo fields. The code never assumes nodes named
ENTRY/EXIT exist, and no chain tab / wizard / graph was added.

## 6. Adding future extensions (FR-04)

Order of preference:

1. Only needs the Mihomo REST API → add a function under
   `src/functions/restful/` (or extend the service layer).
2. Only needs config processing → add a module under `src/extensions/` and
   compose it into `prepare_and_apply` as a new stage, with a settings entry in
   the sidecar file. Keep `profile.rs` unaware of the details.
3. Needs UI → register a new tab following upstream `TabContent` / `TuiWidget`.

For each: `new module → stable service entry → sidecar setting → tests →
(only if truly needed) a page`. Do not build a generic plugin loader, RPC
framework, or SDK ahead of real requirements. Do not add tabs to the seven
existing upstream ones.

## 7. Testing

```bash
# TypeScript unit/integration + CLI/TUI parity (fake cores/controller/service)
cd packages/clashtui
npm ci
npm run typecheck
npm test

# clean-copy final acceptance (also installs the tarball)
npm run accept
```

The suite covers: no-sidecar baseline, valid override (incl. verifying the
script sees the *post-override* config), `mihomo -t` rejection, non-JSON stdout,
timeout, disabled-hook-without-Node.js, reload-failure rollback, and concurrent
applies. It runs entirely in a temp dir on free loopback ports and never
touches a production proxy. The Rust-era `tests/mihomo_cli.sh` shell suite was
removed with the Rust tree; `examples/mihomo-cli` remains an optional exercise
for manual use and is not covered by the package test command.

## 8. `mihomo-cli` — 用户侧日常操作脚本

`examples/mihomo-cli` 是可整体拷贝的 L3 资产，安装到 `<config-dir>/extensions/mihomo-cli`
并设为可执行即可。它只依赖 `curl` + `jq`，通过 mihomo REST API 和 clashtui
CLI 工作，**不链接 Rust 时代项目的内部实现**，因此上游升级后无需重新编译。

| 命令 | 作用 |
|---|---|
| `mihomo-cli status [--fast\|--speed]` | 总览 + 出口 IP + 延迟 + 连接/流量（--speed 测下载带宽） |
| `mihomo-cli doctor [--json] [--network]` | 只读体检：API/服务/关联/配置校验/字段对比/TUN/扩展/备份；退出码 0/1/2 |
| `mihomo-cli plan [PROFILE] [--json]` | 只读预览：同一候选生成 + `mihomo -t` + 字段级差异 + 是否需重启 |
| `mihomo-cli ip` | 实际出口 IP + 当前链路（含 dialer-proxy 判定） |
| `mihomo-cli node`、`mihomo-cli node PROXY`、`mihomo-cli node PROXY 3` | 列出并切换节点 |
| `mihomo-cli speed [组名]` | 组内节点测速并按延迟排序 |
| `mihomo-cli sub`、`mihomo-cli sub real` | 列出并切换订阅（走完整事务部署） |
| `mihomo-cli update [PROFILE]` | 下载订阅更新（当前订阅在锁内自动重新应用） |
| `mihomo-cli tun`、`mihomo-cli tun on`、`mihomo-cli tun off` | TUN 状态 / 开关（写 override + 校验部署 + 重启） |
| `mihomo-cli conn [N]`、`conn --json` | 当前活跃连接（默认 20 条，最新在前） |
| `mihomo-cli conn watch [秒]` | 持续对比快照，只打印新出现 / 已断开的连接 |
| `mihomo-cli start`、`mihomo-cli stop`、`mihomo-cli restart` | 内核服务启停 |
| `mihomo-cli log [N]` | 最近 N 行服务日志（journalctl） |
| `mihomo-cli log conn [N] [--level L] [--timeout 秒]` | 从控制接口实时抓取连接日志（默认 50 条 / 8 秒） |
| `mihomo-cli ui` | 面板与控制接口地址 |
| `mihomo-cli hook`、`on`、`off`、`set 文件.mjs`、`test` | 查看 / 开关 / 替换 / 试跑覆写脚本 |
| `mihomo-cli mixin [edit]` | 查看 / 编辑 mixin.yaml |
| `mihomo-cli env on\|off` | 打印当前终端代理变量命令 |

`mihomo-cli tun on|off` 走的是「拿同一把配置锁 → 备份 override 和 live →
写 `<config-dir>/mihomo/core_override_config.yaml` → `profile select`
（`mihomo -t` 校验 + 原子写入 + 失败回滚）→ 重启服务 → 验证运行态」，
和 clashctl 的 stop→edit→start 一致。备份在改动前创建为 `0600`，只保留最近
20 份本工具命名的备份。TUI Settings 页那个开关只改运行时内存，不落盘；
要持久就用 `mihomo-cli tun`。必须重启的原因：mihomo 的 reload 不会释放旧
TUN 设备，直接重开报 `device or resource busy`。服务没有 `CAP_NET_ADMIN`
时脚本会在改动前直接拒绝，并打印需要的 systemd drop-in。

重启失败、验证不一致或应用失败时，脚本会按顺序恢复 override 和 live、重启旧服务并
重新读取 `/configs` 的 TUN 状态；只有运行态确实回到旧值才显示恢复成功。否则明确列出
已恢复的文件、未知状态和备份路径，不声称「全部回滚」。

TUN override 的编辑优先使用 mikefarah yq v4（完整 YAML）；没有 yq 时退化为保守的
块格式编辑器，遇到 `tun: {...}` 或其他无法安全改写的结构会直接失败，不会部分重写。

`mihomo-cli status` 默认并行探测出口 IP、直连 IP（TUN 开启时跳过并注明）
和代理延迟，并从 `/connections` 读连接数与累计流量；`--fast` 跳过网络探测，
`--speed` 额外下载约 2 MB 估算带宽。TUI 暂停更新，日常以 `mihomo-cli` 为主。

控制接口只来自本实例的 `mihomo/core_override_config.yaml` 里的
`external-controller`（或显式 `CT_API`），不再猜测 9090/19090/9092/9091；
`secret` 从同一 override 或 `CT_SECRET` 读取，并通过 `Authorization: Bearer`
发送，不写入 URL。这样不会把一次 reload 误发到另一个正在运行的实例。

`mihomo-cli hook set` 先在**临时文件**上做 `node --check`（保留 `.mjs` 后缀），
语法通过后才原子替换配置中的脚本路径，再自动重新应用一次配置；失败时恢复旧脚本
（首次安装则移除新脚本）并尽量重新应用旧配置，恢复不了会明确说明运行态未知。

`mihomo-cli doctor` 默认只读、不联网、不改 live/DB/服务/配置；`--json` 带
`schema_version: 1`，退出码 0=无 error、1=有 error、2=参数/执行错误。unknown
会单独显示，不会伪装成通过。`--network` 才会做带超时的出口探测，不做带宽测试。

`mihomo-cli plan [PROFILE]` 复用真正的候选生成和 hook/mixin 阶段，执行
`mihomo -t`，只打印顶层键变化、有限字段和是否需重启；不写 live、DB、服务、快照或
备份，也不刷新 provider 文件（按当前磁盘状态预览）。启用覆写脚本时会明确提示：
预览会执行用户代码，不能承诺完全无副作用。
预览与真正 apply 之间输入可能变化，apply 不会声称与预览逐字节一致。

### 可选定时更新

`examples/systemd/mihomo-cli-update.service` 与 `.timer` 是**用户主动安装**的示例，
默认不启用。它们调用 `mihomo-cli update`（同一配置锁 + 事务部署），失败时保留旧
运行态并以非零退出，由 journal 记录；定时器只在下一个周期重试，不会形成紧密重试循环。
无图形会话的 VPS 需要 `loginctl enable-linger $USER`；文件中的路径/用户按实际修改。

完整迁移清单见 `docs/PORTING.md`。
