# Final integration acceptance

Task 7.1 run on the target machine. The acceptance script starts from a clean
copy of the repository (no `node_modules`, `dist`, generated files, Cargo
files or `target/`), uses an isolated npm cache, and never reads the live
clashtui configuration or contacts a real proxy/controller.

## Environment

| Item | Value |
| --- | --- |
| OS | Linux `6.8.0-124-generic` |
| Architecture | x64, 4 CPUs |
| Node.js | `24.19.0` |
| npm | `11.17.0` |
| Date | 2026-11-29 |

## Reproduce

```bash
cd packages/clashtui
npm run accept
```

The script:

1. copies the repository to a temporary clean tree;
2. runs `npm ci` with an isolated `npm_config_cache`;
3. runs `npm test` — CLI parity plus the TUI PTY suite;
4. hashes the checked-in fixtures before and after to prove they are unchanged;
5. asserts no `Cargo.toml` or `target/` was recreated;
6. packs the production tarball, installs it into a separate prefix, and
   checks the installed `clashtui --version`;
7. runs the full seven-page TUI PTY suite against the **installed** binary.

`--keep` retains the temporary tree for inspection; the default removes it.

## Result

| Check | Result |
| --- | --- |
| Clean locked install (`npm ci`) | PASS |
| CLI parity + v2 unit/integration suite | **555 passed, 0 failed, 0 skipped** |
| TUI PTY suite, including v2 fixture (source build) | **63/63** |
| Installed package `clashtui` / `clashtui-daemon` | both present; daemon resolves and refuses empty instance |
| TUI PTY suite, including v2 fixture (installed binary) | **63/63** |
| Checked-in CLI/storage/template/provider fixtures | unchanged (SHA-256) |
| `Cargo.toml` / `target/` after acceptance | absent |
| Live clashtui config / proxy contacted | no |

## Scope covered

- **Command contracts**: clap-compatible help/usage/errors, completion for
  five shells, `profile list/select/update`, `mode`, `service`, disabled
  self-update, startup and lock behavior.
- **TUI**: all seven legacy pages plus the v2 IPC fixture; fake loopback
  controller, fake `/logs` WebSocket, fake `systemctl`, isolated temp config,
  per-page resize, Tab wrap, help, cancellation, normal/error/SIGTERM exit,
  v2 layouts/focus/modal/search/disconnect-reconnect and termios restoration.
- **Storage**: database/serialization fixtures remain byte-identical; no
  fixture was modified by the suite.
- **Failure recovery**: deploy pre-check/reload/health/persistence failures and
  first-install cleanup are covered by the suite.
- **Lock interoperability**: `packages/clashtui/test/lock.test.mjs` exercises
  the kernel `flock(2)` protocol used by earlier clashtui versions, including
  an external `flock` holder, timeout diagnostics and inherited handles. The
  Rust source/build path no longer exists, and the release neither reads nor
  imports the legacy config tree, so no host fallback binary is assumed here.
- **Terminal restoration**: covered by the installed-binary PTY run.

## Documentation verification (7.2)

The current install, user and developer documentation was reviewed against the
packaged tarball.

- **Fresh install**: followed the README/`INSTALL-LINUX.md` source path
  (`npm ci` → `npm run install:linux -- --prefix …`) in a new prefix; the
  installed `clashtui --version` and `--help` worked without a live controller.
- **Rollback**: followed the documented uninstall + previous-tarball install
  path with a repacked prior-version build (`0.3.2-prev.0`). The installed
  version changed as expected, then the current tarball was reinstalled. A
  sentinel under an isolated `CLASHTUI_CONFIG_DIR` survived uninstall,
  rollback and reinstall. No real previous **Node** release asset exists yet,
  so this validates the mechanism rather than a historical asset.
- **Current vs historical docs**: added `docs/README.md` and
  `docs/DEVELOPMENT.md`; marked the Rust architecture, upstream/porting,
  optimization and old cutover documents as historical; removed platform
  binary/self-update instructions from the user guide and added upgrade,
  rollback, config-backup and deploy-recovery guidance.
- **Package status**: the package README no longer describes skeleton commands;
  the known Mihomo-only CLI apply and sing-box update re-apply limitation are
  stated explicitly in `docs/CLI-USAGE.md`.
- **Links**: current README/docs relative links resolve; historical docs are
  labeled and excluded from current setup paths.

## Scope adjustment (2026-11-29)

The owner narrowed the product to **Mihomo on Linux**. sing-box CLI
selection/update and TUI template generation are explicitly unsupported, and
macOS/Windows are not release targets. This is recorded in the OpenSpec
proposal/design/tasks and is no longer counted as an incomplete migration.
The Rust host binary `/usr/local/bin/clashtui-mihomo` was verified with
`--version`/`--help` under an isolated config and is retained as the manual
rollback artifact; its source/build path is gone. The rollback window remains
open until the owner explicitly retires it.

The migration task list is complete (34/34). The OpenSpec change was archived
on 2026-11-29 as
`openspec/changes/archive/2026-11-29-migrate-clashtui-cli-tui-to-typescript`
with `--skip-specs` (the change declares `skip_specs: true`; no capabilities).
`openspec list` shows no active change.


## v2 addendum (2026-11-29)

- Full suite: **555 passed, 0 failed**; typecheck clean.
- TUI PTY: **63/63** checks, including the v2 fixture's three layouts, dynamic
  focus, modal draft retention, shortcuts/search, isolated endpoint loss and
  recovery, SIGINT/SIGTERM and terminal restoration.
- `npm run accept` passed from a clean copy: locked install, tests, fixture
  hash check, pack, isolated-prefix install, both bins, installed-binary PTY.
- `clashtui-daemon` is a package bin; the clean-prefix installer starts it
  against an empty isolated instance and requires a normal startup refusal, not
  a module-resolution crash. The generated core unit points at the instance
  `bin/current` path, not the npm prefix.
- Resource evidence: five-minute idle manager **70.2 MiB RSS / 0% CPU**;
  controlled history pressure kept **1000 records / 480,000 B**. TUI fixture
  **103 MiB**; script child **41.3 MiB**; core not measured (no isolated binary).
  See [`RESOURCE-REPORT.md`](./RESOURCE-REPORT.md).
- Service evidence is sandbox/static only: generated units verify and a
  transient user unit stop leaves the independent core unit active. OpenRC was
  not runtime-tested. See [`SERVICE-ACCEPTANCE.md`](./SERVICE-ACCEPTANCE.md).
- No live config, production socket, controller, service install or migration
  was touched. Production migration remains an explicit separate action.

## Cleanup addendum (11.1/11.2)

- Removed sing-box template generation/conversion modules, candidate
  serialization, provider refresh, TUI core switch/stop-all and the
  launchd/nssm service branches. The current client's sing-box handling is a
  clear refusal that points to the explicit migration importer; old DB/profile
  readers remain only for migration.
- Removed the sing-box section from current config defaults, theme selection,
  CLI help/completion/profile filters and package keywords/description.
  `settingsOps`/status/service pages are Mihomo-only.
- New/default `clashtui.db` serialization omits an empty legacy sing-box
  section; non-empty old records are preserved for the importer.
- Full suite after cleanup: **555 passed, 0 failed**; typecheck clean. Clean-copy
  acceptance still passes with both package bins and **63/63** PTY checks.
