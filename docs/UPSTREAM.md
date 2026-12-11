# Historical origin and Rust-era baseline

> **Historical document.** This page records the original repository
> relationship and Rust-era implementation. Its merge notes, paths, and Cargo
> commands do not describe the maintained TypeScript product. For current
> source layout and commands, see [`DEVELOPMENT.md`](./DEVELOPMENT.md).
>
> The core-specific rows below describe that historical Rust snapshot only.
> The maintained product and public release support Mihomo only; sing-box
> execution and templates are not supported.

The initial Rust baseline was a **fork of [`JohanChane/clashtui`](https://github.com/JohanChane/clashtui)**
with an extension layer for Mihomo. The maintained product now lives in
[`She1ry/mihomo-tui`](https://github.com/She1ry/mihomo-tui).

## Baseline (recorded at fork time)

| Item | Value |
|---|---|
| Upstream `main` SHA | `8eb76a1253161434ae8d5c0ad68821cb84a7cd12` |
| Verified | `git ls-remote https://github.com/JohanChane/clashtui.git HEAD` returned exactly this SHA on 2026-11-13; fork branch was pinned to it |
| Old project (context only) | `She1ry/bettbox-tui` `main` = `f7456482c0cb8570e8cabd58e2e09b36f4da2ae9` (NOT merged into this repo) |
| Target OS / arch | Linux (Ubuntu), x86_64, headless VPS over SSH |
| Toolchain | rustc / cargo `1.97.1` (`8bab26f4f 2026-07-14`) |
| Runtime (optional hook) | Node.js `v24.19.0` |
| Mihomo | `Meta v1.19.29` |
| License | MIT (upstream `LICENSE`, `Copyright (c) 2025 JohanChane`) — retained unchanged; `Cargo.toml` states `MIT OR Apache-2.0` as upstream does |

Remote setup used:

```bash
git remote rename origin upstream        # upstream -> https://github.com/JohanChane/clashtui.git
git checkout -b feat/mihomo-safe-deploy 8eb76a1253161434ae8d5c0ad68821cb84a7cd12
git fetch upstream
```

## Files changed relative to upstream

The guiding rule from the migration spec: **keep the fork mergeable.** All new
logic lives in `src/extensions/`; only a handful of upstream lines are touched.

| File | Change | Why it could not live purely in `extensions/` |
|---|---|---|
| `Cargo.toml` / `Cargo.lock` / `deny.toml` | add `toml = "0.8"` | the sidecar settings file is TOML; one small direct dependency |
| `Cargo.lock` | regenerated for `toml` + 5 transitive crates | required for `cargo --locked` CI |
| `src/main.rs` | `mod extensions;`; init a stderr logger for CLI mode; print `{e:#}` (full anyhow chain) | module registration; make extension warnings/errors visible to CLI users (upstream only logged in TUI mode) |
| `src/cli.rs`, `src/cli/handler.rs` | `profile select --plan [--json]` preview entry; `profile update` now exits non-zero when any update/reapply fails | reuses the real candidate/validation stages without writing live/DB/service; makes the systemd timer gate meaningful |
| `src/config/util.rs` | `load_save!::to_file` now writes via private temp file + atomic rename | prevents a failed DB/config write from truncating the existing file |
| `src/functions/file/profile.rs` | Mihomo branch of `select()` now takes the shared config lock **before** preparing the candidate, passes it to `extensions::prepare_and_apply(..., lock, persist)`, and `db::set_current` runs inside that lock only after a successful deploy. `update_profile` now returns an error when the download was saved but the live re-apply failed. | this is the single config-apply entry point; the spec requires one transaction from candidate prep through DB persistence, and honest "download OK / apply failed" reporting |
| `src/functions/file/profile/profile.rs` | `#[allow(dead_code)]` on `LocalProfile::sync_to_disk` | no longer used by the Mihomo apply path; kept so upstream edits to this file still merge cleanly |
| `src/extensions/**` | **new**: `mod.rs`, `provider_txn.rs`, `settings.rs`, `script_override.rs`, `deploy.rs`, `process.rs`, `mixin.rs`, `snapshot.rs`, `safety.rs`, `state.rs` | all new functionality |
| `src/config.rs` | `init_with_mode` (`ReadOnly` vs `ReadWrite`), install classification (empty / existing / partial / orphaned state), `replace_data`, no eager template migration | a missing `config.yaml` must never reset an existing install; read-only commands must not write |
| `src/config/database.rs` | `Profile.core`; explicit `*_for(core, ...)` lookups/removals; `get_current() -> Option<Profile>`; `set_current` returns `Result` | same-name profiles in mihomo/sing-box must not share records; no `Unknown` placeholder / panic |
| `src/functions/file/profile.rs` | DB mutations go through `extensions::state`; profile/core-scoped file paths; safe/atomic writes; sing-box uses the deploy transaction | cross-process DB consistency and one apply transaction for both cores |
| `src/functions/file/profile/profile.rs` | local profile path selected by `Profile.core` | file path must follow the record's core, not the active core |
| `src/functions/file/template.rs` | validated resource paths, atomic writes, in-place `RULE-SET` expansion, deterministic node renaming, migration flush | path confinement, correct no-provider routing, stable generated configs |
| `src/functions/file/template/singbox.rs` | subscription format normalization, atomic cache | a whole sing-box config must not be cached as a proxy list |
| `src/functions/restful.rs` / `utils.rs` | downloads return bytes, check status, follow redirects manually (auth same-origin only), 32 MiB cap; controller requests refuse redirects and non-2xx | failure truthfulness and credential boundary |
| `src/functions/command/utils.rs` | default openers use argv, custom `%s` → `"$1"`; non-zero exec is an error | no shell injection through a path; honest service results |
| `src/functions/command/{linux,macos}.rs` | permission repair uses per-command argv | no `sh -c` with file paths/group names |
| `src/tui/tab/files/**` | cursor resolved against the filtered list; template Enter/preview implemented; import writes atomically; core-switch persists via the store | filtered-list actions must not hit a hidden item; no `todo!()` in supported paths |
| `src/tui/tab/logs.rs` | bounded pending queue + drop counter, worker restart on core change, `wss` TLS, Authorization header | pause/backpressure and instance identity |
| `src/tui/tab/srvctl.rs` | core switch persisted through `db::set_core_type` | no whole-DB overwrite from the TUI |
| `src/main.rs` | exit codes for init/TUI errors; no unconditional `CONFIG.save()`; TUI module behind `tui` feature | honest process status and read-only safety |
| `build.rs` | no `git config` side effect; archive-friendly version; watches HEAD/ref | reproducible builds must not rewrite developer config |
| `tests/cli_state.rs`, `tests/build_metadata.sh` | **new**: process-level init/read-only/sing-box rollback and no-Git build tests | regression gates for the above |
| `tests/mihomo_cli.sh` | **new**: sandboxed `mihomo-cli` tests (fake curl/clashtui/systemctl/sudo), now also covers `doctor`, `plan`, `update`, `conn`, `conn watch`, `log conn`, TUN recovery, hook rollback and API/secret selection | no root, no real service, no network |
| `tests/extensions_integration.sh` | **new**: end-to-end CLI test with real `mihomo -t` + Node.js | spec FR-04 integration test, runnable without an interactive terminal |
| `tests/fetch_mihomo.sh` | **new**: pinned Mihomo download + SHA256 verification | reproducible integration gate; `MIHOMO_VERSION=latest` is only for the non-blocking job |
| `.github/workflows/extensions.yml` | **new independent workflow**: sandboxed CLI tests, pinned real integration, latest compatibility (`continue-on-error`) | does not edit upstream `ci.yml` |
| `examples/systemd/**` | **new examples**: user timer/service for `mihomo-cli update` | opt-in, not installed automatically |
| `examples/**`, `docs/**`, `README.md` | **new/updated**: docs, disabled example config/script, fork notice | spec deliverables |

Explicitly **NOT** changed (to minimise upstream conflicts):

- The 7 existing TUI tabs (`src/tui/tab/*`) — no new tab, no re-layout.
  TUI updates are paused (CLI-first); persistent TUN control lives in `mihomo-cli`.
- `src/functions/restful/proxies.rs` — provider parsing, node IDs, delay history.
- `src/functions/restful.rs` `reload()` / `request()` — reused as-is.
- `src/functions/command.rs` `check_config()` — reused conceptually; the new
  `deploy` module runs its own `mihomo -t` with a **bounded timeout**.
- `keymap.yaml`, `theme.yaml`, Profile DB format, feature definitions, keybind
  protocol.
- The original Rust snapshot retained upstream's `select_singbox` path. Later
  Mihomo-only maintenance removed sing-box execution and template support; the
  maintained TypeScript package accepts Mihomo input and explicitly refuses
  sing-box-shaped configurations.

### Why the enhanced deploy path is Unix-gated

`deploy.rs` uses `flock`, `fsync`, `0o600` temp files and atomic `rename`
on Unix (the primary Linux VPS target). On Windows it falls back to a
create-dir lock + plain write, preserving upstream semantics. macOS uses the
Unix path. This satisfies the spec's "only enable the enhanced path on Linux,
do not silently break upstream platforms" clause. The JS override hook and
the TOML sidecar are cross-platform.

## Merging future upstream changes

```bash
git fetch upstream
git merge upstream/main            # or: git rebase upstream/main
# resolve conflicts, then run the full gate:
cargo fmt --all -- --check
cargo clippy --locked --all-targets --all-features -- -D warnings
cargo test --locked --all-features
bash tests/mihomo_cli.sh                 # sandboxed, no root/network
bash tests/fetch_mihomo.sh /tmp/mihomo   # pinned version + checksum
CLASHTUI_BIN=target/debug/clashtui MIHOMO_BIN=/tmp/mihomo REQUIRE_DEPS=1 \
  bash tests/extensions_integration.sh
```

### Likely conflict hotspots

1. **`src/functions/file/profile.rs::select()`** — the highest-risk file. If
   upstream rewrites the Mihomo apply sequence, re-apply the pattern: acquire
   `extensions::deploy::ConfigLock::acquire_for(&out_path)` **before** reading
   profiles and preparing the candidate, then call
   `extensions::prepare_and_apply(candidate, &out_path, &profile_name, lock, persist)`
   from `spawn_blocking`, where `persist` calls `db::set_current` and restores
   the previous in-memory selection if the DB write fails. Do not reintroduce
   `sync_to_disk()` + unchecked `reload()`, and do not move `set_current` back
   outside the lock.
2. **`Cargo.toml` / `Cargo.lock`** — if upstream adds deps, keep `toml`.
3. **`src/main.rs`** — small edits (module + logger + error chain); trivially
   re-applied.
4. **`src/cli.rs` / `src/cli/handler.rs`** — the `--plan`/`--json` flags on
   `profile select`; re-apply if upstream restructures the CLI enum.
5. **`src/config/util.rs`** — `to_file` atomic-write change. If upstream
   rewrites the `load_save!` macro, keep the temp-file + rename semantics: a
   failed DB write must not truncate the existing DB.
6. **`src/functions/file/profile/profile.rs`** — only a lint attribute.

`src/extensions/**` is isolated and should never conflict with upstream
(upstream has no such directory). User scripts and `extensions.toml` live in
the config dir, **never in Git**, so upstream updates cannot overwrite them.

## CI

Upstream `.github/workflows/ci.yml` is reused unchanged (fmt / clippy / test /
build on Linux, macOS, Windows). New unit tests are ordinary `#[cfg(test)]`
tests and are picked up by `cargo test --all-features`. `tests/mihomo_cli.sh`
is fully sandboxed (fake curl/clashtui/systemctl/sudo) and needs no network or
root. `.github/workflows/extensions.yml` adds a **pinned** Mihomo
`v1.19.29` + SHA256 integration gate (required) and a separate **latest**
release job with `continue-on-error: true`. CI mode sets `REQUIRE_DEPS=1`, so a
missing `mihomo`/`node` fails instead of silently skipping. Local manual runs
still show a clear `SKIP` message.

## Monthly ecosystem radar (`docs/radar/`)

Since the ecosystem-drift record above is a point-in-time snapshot, a monthly
radar keeps it fresh: `.github/workflows/radar.yml` collects releases, watched
commits and repository metadata from the upstream ecosystem into `raw`
artifacts, and renders `docs/radar/YYYY-MM.md` from them
(`packages/clashtui/src/radar/`).

**The monthly report is a lead, not evidence.** An entry only says what an
upstream changelog claims about *upstream*; it never establishes behaviour in
this repository, and it never justifies changing a contract in
`openspec/specs/` by itself. Read the linked original before deciding anything.
Human dispositions (`→ change <name>` / `→ rejected: <reason>`) are written
directly into the report file and survive regeneration.

Two watched sources have already been renamed upstream (the manifest tracks
their current names). This is exactly why the radar compares the API's
`full_name` against the configured name instead of trusting a 200 response —
GitHub redirects make a rename look like a healthy source (see
[`PITFALLS.md`](./PITFALLS.md), "Redirects make an upstream rename invisible"):

| Old repository name | Renamed to (tracked today) |
|---|---|
| `mihomo-party-org/mihomo-party` | `mihomo-party-org/clash-party` |
| `nelvko/clash-for-linux-install` | `nelvko/clashctl` |
