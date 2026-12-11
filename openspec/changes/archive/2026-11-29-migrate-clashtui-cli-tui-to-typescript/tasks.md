# Tasks

> **Scope update (2026-11-29): Mihomo on Linux only.** sing-box CLI selection/
> update and TUI template generation are unsupported by owner decision, and
> macOS/Windows are not release targets. Checks below record the Mihomo/Linux
> work that was delivered; sing-box-specific portions are N/A rather than
> incomplete work. The Rust source/build path is gone; the host Rust binary
> remains a manual fallback (`docs/RUST-ROLLBACK.md`).

## 1. Baseline and TypeScript foundation

- [x] 1.1 Record the current CLI command/flag/help/output/exit-status contract, read-only command matrix, seven TUI page flows and key bindings, extension API, and representative config fixtures; verify the inventory is checked against the Rust implementation and uses isolated fixtures only.
- [x] 1.2 Create the strict TypeScript ESM package, npm lockfile, scripts, supported Node.js LTS range, and compiled CLI entry point; verify a clean dependency install and production build from a clean checkout.
- [x] 1.3 Select and document the CLI parser and implement the command skeleton; verify version/help output and parsing for every existing command and option against the baseline inventory.
- [x] 1.4 Build the Ink terminal feasibility spike for alternate screen, keyboard navigation, resize, streamed logs, async cancellation, and terminal restoration; verify each behavior in a pseudo-terminal and record a go/no-go result, updating the design with a compatible alternative before porting screens if Ink fails.

## 2. Configuration, filesystem, and process safety

- [x] 2.1 Implement configuration and data adapters for the existing paths, environment/CLI overrides, YAML/JSON/TOML formats, and schema defaults; verify round-trip compatibility with checked-in fixtures and document the unchanged data layout.
- [x] 2.2 Implement config-directory initialization, read-only startup, path confinement, and symlink checks; verify read-only commands create or modify no managed files and document the filesystem boundary.
- [x] 2.3 Implement private atomic writes, file/directory syncing, permission preservation, backups, and restore helpers; verify successful replacement and injected write/rename failures in temporary directories and document recovery behavior.
- [x] 2.4 Implement the Linux `flock` adapter, timeout diagnostics, inherited descriptor validation, and child-process lock handoff; verify contention and mutual exclusion with the Rust executable, forged/mismatched handles, timeout, and missing-lock-utility behavior, then document the lock contract.
- [x] 2.5 Implement state database mutations with lock ordering, fresh on-disk reads, atomic persistence, and post-write in-memory updates; verify concurrent mutations do not lose fields and document the state-file format and lock order.
- [x] 2.6 Implement the shell-free process runner with argument arrays, bounded output, timeout/cancellation, process-tree termination, and secret redaction; verify timeout, output-cap, child cleanup, and redaction cases and document its supported execution rules.

## 3. Shared application services and deployment

- [x] 3.1 Port profile and template parsing/transformation, including the Mihomo path; verify output against representative Rust-generated fixtures and document supported profile types. **Scope:** the sing-box path is retained but unsupported (Mihomo-only decision).
- [x] 3.2 Port `.mjs` override and mixin execution through the existing extension interface; verify existing sample hooks produce compatible results and document hook inputs, outputs, and errors.
- [x] 3.3 Implement plan/preview candidate generation and core validation without writes; verify validation failures and the plan path leave live config, state, service, snapshots, and backups unchanged, then update CLI usage documentation.
- [x] 3.4 Implement the locked deployment transaction, conflict detection, private backup, atomic commit, reload/health check, persistence callback, and rollback result states; verify success and each failure stage with fake core/service processes and document recovery outcomes.
- [x] 3.5 Port controller requests, mode changes, service restart/stop, subscription refresh, and related profile operations; verify behavior with fake HTTP/controller and service processes and update the operational command documentation.

## 4. CLI parity

- [x] 4.1 Implement shared CLI startup, config selection, verbosity, version metadata, and shell completion; verify parsing, completion output, and exit behavior against the Rust CLI baseline and update installation/CLI documentation.
- [x] 4.2 Port `profile list` filters and name-only output; verify all filters and read-only behavior against fixture databases and document the options.
- [x] 4.3 Port `profile select`, including plan and JSON modes; verify output shape, exit statuses, and no-write guarantees against the baseline fixtures and document the command. **Scope:** mihomo selection/apply is supported; sing-box selection is explicitly rejected.
- [x] 4.4 Port `profile update` options and update-all behavior; verify each option combination and its profile/live-config side effects with fake services and document the command. **Scope:** mihomo update is supported; current sing-box re-apply is unsupported and documented.
- [x] 4.5 Port `mode` query/set and `service restart|stop` including soft restart; verify command output and failures with fake controller/service processes and document the commands.
- [x] 4.6 Preserve the currently disabled `update clashtui|mihomo` behavior and its explicit errors; verify both targets return the same documented unsupported result and update help text if needed.

## 5. TUI parity

- [x] 5.1 Implement TUI startup/shutdown, alternate-screen handling, raw input, resize, signals, and terminal restoration using the framework selected by the spike; verify normal exit, error exit, and cancellation restore the user's terminal and document launch behavior.
- [x] 5.2 Port global navigation, key bindings, help, and theme handling plus Status and Proxies pages; verify keyboard flows, loading/error states, resize, and controller interactions with a fake backend and update the TUI guide.
- [x] 5.3 Port Files/Profile and Files/Template pages and their edit/select/update flows; verify profile changes use shared services and retain deployment safety, then update the TUI guide. **Scope:** mihomo profile/template workflows are supported; sing-box template generation is not ported and is marked unsupported.
- [x] 5.4 Port Logs and Connections pages, including refresh/stream behavior and cancellation; verify bounded rendering and error recovery with fake streams and update the TUI guide.
- [x] 5.5 Port Service Control and Settings pages; verify service actions use the shared process/service adapters and settings persist in the existing format, then update the TUI guide.
- [x] 5.6 Run a page-to-page keyboard and terminal lifecycle regression pass; verify all seven pages can be entered, used, resized, and exited without a stuck terminal or unintended live-proxy access.

## 6. Packaging and cutover

- [x] 6.1 Implement the Linux install/launch path for the compiled TypeScript application and production dependencies; verify installation and CLI/TUI startup from a clean checkout using the documented Node.js LTS runtime.
- [x] 6.2 Update CI, release packaging, and user documentation for the Node.js runtime and lockfile; verify the clean CI/release workflow builds the distributable and the install instructions work as written.
- [x] 6.3 Add a staged cutover and rollback procedure that keeps the Rust executable available until acceptance; verify launcher switching and rollback against unchanged config fixtures and ensure no migration test targets the live proxy. **Evidence:** the staged launcher test existed while the Rust tree was present; the host Rust binary remains available as the fallback artifact.
- [x] 6.4 Measure clean install size, build output size, cache growth, and build duration on the target machine; verify the measurements are recorded with reproducible commands and document only cleanup options supported by those measurements.
- [x] 6.5 After the rollback window and parity acceptance, remove the Rust CLI/TUI build and release path and obsolete Rust implementation files; verify the supported build/install path no longer invokes Cargo and does not recreate the old `target` directory. **Accepted deviation:** the source/build path is removed while the installed host binary is retained until explicit owner retirement (see `docs/RUST-ROLLBACK.md`).

## 7. Final integration acceptance

- [x] 7.1 Run the complete CLI and TUI parity suite from a clean install with isolated config data and fake core/controller/service processes; verify command contracts, all seven page flows, unchanged storage formats, failure recovery, lock interoperability, and terminal restoration.
- [x] 7.2 Review the final install, rollback, user, and developer documentation against the released package; verify a fresh installation and rollback can be completed using only those instructions.

## Workflow follow-up

- [x] Archive this OpenSpec change after implementation parity acceptance and project review are complete.
  Archived on 2026-11-29 as
  `openspec/changes/archive/2026-11-29-migrate-clashtui-cli-tui-to-typescript`
  with `--skip-specs` (the change declares `skip_specs: true`; no capabilities).
- [x] Verify the archived specs and change status. `openspec list` reports no
  active change and the archived directory contains this task file; the
  `openspec/specs` tree remains intentionally empty.
