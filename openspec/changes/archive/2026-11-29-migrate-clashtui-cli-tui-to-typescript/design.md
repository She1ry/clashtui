# Design

## Context

See `proposal.md` for the motivation and scope. The current Rust binary combines a Clap CLI with a TUI entered when no subcommand is given. Both layers rely on shared configuration, profile/database code, service and controller operations, and deployment safeguards. JavaScript extension hooks already exist, while user data is stored in YAML and other existing formats that must remain readable and writable without conversion.

The project is planned and release-gated for Linux. The migration preserves
the existing Mihomo command and screen behavior, including read-only commands
that do not create or repair managed files. The OpenSpec specs artifact is
skipped because no capability specification exists.

**Scope update (2026-11-29): Mihomo-only.** The owner will use only mihomo and
does not require sing-box support. The TypeScript port retains some sing-box
code paths from the parity work, but they are not supported: sing-box CLI
selection/update and TUI template generation are explicit gaps, not pending
acceptance work. macOS/Windows service branches remain upstream code but are
not built, tested or claimed as supported. The original “no behavior delta”
goal applies to the supported Mihomo/Linux surface.

## Goals / Non-Goals

**Goals:**

- Use TypeScript and Node.js for both CLI and TUI so shared operations have one implementation and one language.
- Keep current configuration, profile, extension, and deployment behavior compatible through a staged cutover.
- Keep a manual rollback path to the previously installed Rust executable while the new package is being adopted; the repository no longer builds Rust.
- Measure installed dependency and build sizes on this machine as part of the migration.

**Non-Goals:**

- Add product features, change profile/configuration formats, or perform a user-data conversion.
- Migrate code that is outside the project's Rust CLI and TUI, including `examples/mihomo-cli`.
- Support sing-box as a release target, or claim macOS/Windows support.
- Preserve a Rust-oriented upstream merge workflow; future upstream behavior changes will need to be ported to the TypeScript implementation.
- Build a standalone executable without a Node.js runtime.

## Decisions

### TypeScript on Node.js, compiled to ESM JavaScript

Use strict TypeScript, compile to ESM JavaScript for distribution, and declare a supported Node.js LTS range in package metadata and CI. Use a committed npm lockfile and keep TypeScript/compiler-only tooling out of runtime dependencies. Python with Textual was considered; TypeScript is selected because the project already has JavaScript extension hooks and the user's routine work is split across JavaScript/TypeScript and Python. One language for the CLI, TUI, and hooks keeps the number of concepts and integration boundaries lower. The runtime is acceptable under the user's stated preference for maintainability.

**Package location: `packages/clashtui/`.** The Rust crate owns the repository root (`Cargo.toml`, `src/`, `build.rs`) and must stay buildable through the rollback window, so the TypeScript package lives in a subdirectory rather than fighting for `src/`. A standard single-package npm layout keeps the cut-over in task 6.5 a pure deletion of the Rust tree: nothing in the TypeScript package moves or changes path, and root-level `package.json`/workspace plumbing is only added if a second package ever appears. The install and build commands are consequently `npm ci --prefix packages/clashtui` and `npm run build --prefix packages/clashtui`.

**Node.js baseline: `>=22` (LTS).** Node 22 is the oldest current LTS with the required terminal and `node:test` behaviour, and Ink 8 declares the same floor (`engines.node: ">=22"`), so the runtime constraint and the TUI dependency agree instead of the project carrying a narrower range than its renderer. `@types/node` is pinned to the 22 line so the type surface cannot silently exceed the declared runtime; Node 24 (installed on the target machine) satisfies `>=22` and is used for local verification. CI exercises 22.x, the declared floor.

The migration does not assume that `node_modules` or npm's cache will be smaller than the old Rust artifacts. Record clean install size, build output size, and build duration before and after cutover; document a cache cleanup approach only if the measured footprint warrants it.

### On-disk formats and configuration adapters

The port keeps the Rust storage layout, formats and defaults unchanged; no user-data migration is introduced. YAML is parsed and emitted with `yaml` 2.9.1 pinned and `lineWidth: 0`: its output for the default `config.yaml` is byte-identical to `serde_norway` (`tests/baseline/store/config.yaml`), including `null` fields and key order. TOML uses `smol-toml` 1.9.1 and is read-only (`extensions/extensions.toml`); JSON uses the runtime parser for the read-only sing-box override. The adapters use an explicit typed schema with the platform defaults and ignore unknown keys exactly like serde structs, so a partial or hand-edited document loads without conversion.

For portable mode, the Rust binary checks `<dir-of-executable>/data` through `current_exe().parent()`. The Node.js equivalent is the resolved directory of the CLI entry script (`process.argv[1]`), not the `node` executable's directory; this is recorded in `docs/STORAGE-LAYOUT.md`. Directory creation, canonicalization and read-only startup rules stay in task 2.2, atomic writes in 2.3.

### CLI parser: Node.js `util.parseArgs` with a model-driven dispatcher

The CLI must reproduce the Rust `clap` 4.5 surface byte-for-byte: help and usage layout, `require_equals` diagnostics, sequential `--help`/`--version` short-circuiting, the auto-generated `help` subcommand, suggestion tips, and later the `clap_complete` scripts. No maintained third-party parser exposes these semantics; wrapping one would mean replacing its help, error and completion layers anyway. The selected design is therefore `node:util.parseArgs` (maintained in Node core, no runtime dependency) as the token parser, driven by a project-owned command model in `packages/clashtui/src/cli/model.ts`, plus a clap-compatible renderer and a small nested dispatcher. The model is the single source of truth for parsing, help/usage rendering, the read-only command matrix, and completion generation in task 4.1. `tests/baseline/cli/` is the parity oracle: the test suite diffs rendered help, version and parse-error output against it.

Alternatives considered: `commander`, `yargs`, `cac`, and `clipanion` all impose their own help/error formatting and exit semantics, which the baseline fixtures contradict — clap prints a command's help to stderr with exit 2 for a missing required subcommand, `--config-dir /x` must fail while `--config-dir=/x` succeeds, and `--help`/`--version` short-circuit in parse order. Keeping the model separate also lets the completion generator emit clap_complete-compatible scripts without re-deriving metadata from a parser library.

### Shared application services beneath CLI and TUI

Keep command parsing and terminal presentation at the edges. Route both CLI commands and TUI actions through shared application services for profiles, config deployment, service control, controller requests, and state updates. Keep profile transformation and safety checks in testable modules that do not depend on terminal rendering. This avoids reimplementing safety rules separately in the two front ends.
 Use Ink as the preferred TUI rendering/input layer, with a small terminal lifecycle adapter for alternate-screen entry/exit, resize, signals, raw input, and output restoration. Before porting all pages, build a focused feasibility spike covering keyboard navigation, resize, log streaming, async work, cancellation, and clean terminal restoration. The task 1.4 spike (`docs/INK-FEASIBILITY.md`) passed 17/17 pseudo-terminal checks with Ink 8.0.0 and React 19.3.1, both pinned in `package.json`; Ink is accepted. Ink does not own the alternate screen or signal teardown, so the lifecycle adapter (alternate-screen writes, `cleanup()` on SIGINT/SIGTERM, cursor restore) and a bounded log buffer remain required.

Port the existing TUI pages and their workflows: Status, Proxies, Files (Profile and Template), Logs, Connections, Service Control, and Settings. Preserve current navigation, key bindings, loading/error states, and theme behavior. Keep UI state local to the TUI; durable settings and profile changes must still go through shared application services.

### Preserve on-disk formats and read-only semantics

Reuse existing configuration and data paths, environment variable `CLASHTUI_CONFIG_DIR`, `--config-dir`, YAML/JSON/TOML formats, and extension file locations. Do not introduce a database migration. Build a read-only/mutating command matrix from the Rust implementation and preserve it: list, read-current-mode, and plan/preview flows must not initialize, repair, migrate, or write managed state.

Put filesystem access behind adapters that enforce path confinement and symlink rules. Atomic writes must use a private temporary file in the destination directory, write and sync the file, rename it into place, and sync the parent directory where supported. Preserve private file permissions, backup retention, and explicit rollback outcomes.

### Keep Linux lock and deployment transaction semantics

Preserve the current `flock` lock-file protocol and lock ordering (configuration/deployment lock before database lock). The TypeScript lock adapter uses the Linux `flock` utility on a descriptor owned by the Node process: a short-lived `flock -x -w <timeout> 9` helper locks the shared open file description, and the descriptor keeps the lock after the helper exits. This preserves the kernel `flock` protocol that Rust processes understand (no directory-lock package). The adapter retains the inherited-lock handoff contract for child processes (`CLASHTUI_LOCK_HELD` / `CLASHTUI_LOCK_PATH` / fd 9), validates dev/ino and confirms the lock before skipping a second acquisition, and exposes the same handoff to its own children. If the lock utility or a valid lock handle is unavailable, a mutating operation must fail closed; read-only commands may continue. See `docs/LOCK-CONTRACT.md`.

The config deployment service must retain the current sequence: acquire the lock before candidate preparation; capture the current live file; validate the candidate with the configured core; detect concurrent changes; keep a private backup; atomically install; reload and health-check; persist related state while the lock is held; and restore disk/runtime state on failure where possible. Preserve actionable failure statuses that distinguish disk restoration from runtime reload and persistence results. The state database adapter must re-read under its own lock before applying a mutation so concurrent updates are not overwritten.

Keep subprocess execution shell-free by default, with argument arrays, bounded output, timeout/cancellation, process-tree termination where available, and the existing secret-redaction rules. Preserve Mihomo validation and the `.mjs` override/mixin interfaces. sing-box validation code may remain but is outside the supported scope.

### Migrate in stages, then switch the entry point

1. Capture the existing CLI help/output contract, read-only behavior, TUI page/key-flow inventory, config fixtures, and extension API behavior. Use isolated temporary config directories and fake core/controller/service processes for acceptance; do not point migration checks at the user's live proxy.
2. Create the TypeScript package skeleton, lockfile, shared service boundaries, CLI parser, and the TUI feasibility spike. Establish the supported Node.js LTS baseline and record a clean install/build size and duration.
3. Port configuration loading, path safety, atomic filesystem operations, lock handling, state database access, and the process runner before higher-level commands depend on them.
4. Port profile/template transformation, preview/update/select/deploy transactions, extension execution, service control, and controller operations. Keep disk schemas unchanged.
5. Port CLI commands and compare help, flags, output modes, exit statuses, and read-only guarantees against the captured contract.
6. Port all seven TUI pages and compare their navigation, actions, error states, keyboard flows, and terminal restoration.
7. Run parity acceptance in isolated fixtures, package from a clean checkout, verify the documented Node runtime and install path, and update Linux install/release/user documentation.
8. Switch the project entry point only after acceptance. The repository removed the Rust build/release path and `target` artifacts in task 6.5. The previously installed host executable is retained as a manual fallback until the owner explicitly retires it; because data formats are unchanged, invoking it needs no data conversion. This is an accepted deviation from the original time-bounded window and is recorded in `docs/RUST-ROLLBACK.md`.

## Risks / Trade-offs

- **The chosen TUI library may not handle this full-screen workflow cleanly** → require the terminal lifecycle feasibility spike before porting pages; treat failure as a design gate, not a reason to ship a degraded TUI.
- **Node dependencies or caches may still consume substantial disk** → measure clean installs and builds on the target machine; keep runtime dependencies lean, remove build-only dependencies from production installs, and document measured cache cleanup options.
- **A lock mismatch could allow simultaneous Rust and TypeScript writers** → retain the same Linux `flock` path and inherited descriptor protocol. Cross-binary contention was exercised while both executables existed; the permanent suite now covers an external `flock` holder. Do not run mutation commands from the old and new CLIs concurrently.
- **Filesystem or rollback behavior may regress during the port** → migrate the safety adapters first and verify failure paths with isolated temporary files and fake core/service processes before enabling the TypeScript writer on user data.
- **The fork will no longer accept upstream Rust changes directly** → treat TypeScript as the maintained source of truth after cutover and port future upstream behavior changes deliberately.
- **Node version differences may affect terminal APIs or dependency support** → pin the supported LTS range and exercise that range in CI and packaging acceptance.

## Open Questions

None that block the migration plan. The Node.js LTS baseline is pinned to `>=22`, the package location to `packages/clashtui/`, the CLI parser strategy to the model-driven `util.parseArgs` design, and the TUI stack to Ink 8.0.0 / React 19.3.1 after the feasibility spike (see Decisions and `docs/INK-FEASIBILITY.md`).
