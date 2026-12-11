# Implementation inventory (task 1.1)

Evidence base for the legacy removal in tasks 1.2–1.4. Every verdict below cites a
source reference; the shipped-file half comes from `npm pack --dry-run` and `dist/`
taken at commit `c49d5bb` (977 tests pass, `tsc --build` clean).

Method: static import graph over `src/**/*.ts` (181 files) with the real roots
(`src/cli/run.ts` treated as terminal so the `run.ts ↔ v2.ts` cycle at
`src/cli/v2.ts:25` cannot fake reachability), then reverse-import grep per candidate
and a call-site read of every branch the legacy path actually uses.

## 1. Shipped surface

| Item | Value | Evidence |
|---|---|---|
| binaries | `clashtui` → `dist/cli.js`, `clashtui-daemon` → `dist/daemon/main.js` | `packages/clashtui/package.json:11-14` |
| library export | `.` → `dist/index.js` | `package.json:15-20` |
| packed files | 727 files, 838.1 kB packed / 4.0 MB unpacked, version `0.3.2` | `npm pack --dry-run` |
| `files` allowlist | `dist`, `README.md`, `LICENSE` | `package.json:21-25` |
| dist modules | 181 `.js`, one per `src` module | `find dist -name '*.js' \| wc -l` |

The tarball therefore ships the entire legacy runtime. `src/index.ts` is not
imported by any product module — it exists only as the barrel the ~115 test files
and `scripts/resource-report.mjs:29` reach `dist/` through, which is why pruning it
is a task-1.2 step and not a no-op.

## 2. CLI routes

Legacy direct-write actions, all dispatched in `src/cli/run.ts` after `start()`
initialises a config root and parses `config.yaml` (`src/cli/run.ts:129-157`):

| Action | Handler call-site | Route definition |
|---|---|---|
| `profile.list` | `src/cli/run.ts:356` | `src/cli/model.ts:341` |
| `profile.select` | `src/cli/run.ts:348` | `src/cli/model.ts:324` |
| `profile.update` | `src/cli/run.ts:335` | `src/cli/model.ts:300` |
| `mode.query` / `mode.rule` / `mode.direct` / `mode.global` | `src/cli/run.ts:309,312` | `src/cli/model.ts:391-400` || `service.restart` / `service.stop` | `src/cli/run.ts:320,329` | `src/cli/model.ts:370,382` |
| `update.clashtui` / `update.mihomo` | `src/cli/run.ts:332` | `src/cli/model.ts:403-412` |
| `tui` (unmanaged branch) | `src/cli/run.ts:294-308` → `runTui` | `src/cli/model.ts:423` |
| `--config-dir` | `src/cli/run.ts:113-126` | `src/cli/model.ts:434` |

Retained v2 actions (`src/cli/model.ts:158-289`, `:353-357`, `:384-387`) go to
`src/cli/v2.ts` and speak IPC only. Two v2 routes are removed by this change:

- `v2.migrate plan|apply|resume` (`src/cli/model.ts:204-208`, `src/cli/v2.ts:231-237`)
  POSTs `/v1/app/migrate/*`, which the daemon never registers
  (`grep -c migrate src/daemon/app-router.ts` = 0; falls through to the no-route
  branch at `src/daemon/app-router.ts:1086`). Dead end-to-end, so removal breaks no
  live behavior — it is the `managed-mihomo-installation` REMOVED requirement.
- `v2.setup.new` (`src/cli/model.ts:195-197`) also has no daemon route. It is
  **unwired but current**: `src/setup/setup.ts:209` writes `instance.json` +
  state-v2. This is the evidence for the design decision that first-run setup must
  be a local coordinator, not a sequence of IPC calls (design.md "Reuse v2
  operations behind a local first-run coordinator"), and it gates task 2.2.

`src/cli/completion/*` derives its tree from `ROOT_COMMAND`, so the completion
scripts shrink automatically once the model is pruned; no separate edit is needed.

## 3. TUI entrypoints

| Entrypoint | Verdict | Evidence |
|---|---|---|
| `runTui` `src/tui/index.ts:6` | remove | called only at `src/cli/run.ts:301` (unmanaged `tui` branch) |
| legacy app shell `src/tui/app.ts:10-22` → `files`,`proxies`,`status`,`connections`,`logs`,`service`,`settings` | remove | reached only through `runTui` |
| `runAppTui` `src/tui/app/run.ts` | **keep** | the production entry, reached at `src/cli/run.ts:265,299` |
| `runV2Tui` / `V2App` `src/tui/v2/run.ts:1220,178` | keep, flagged | reachable only from `src/index.ts:190`; `src/tui/app/app.ts:6` documents it as the migration reference. No task retires it, so deleting it would be unrequested scope |
| `src/tui/v2/{actions,view-state,workflows}.ts` | keep | imported by `src/tui/app/{app,daily-view,models}.ts` |
| `src/tui/shell.ts`, `src/tui/ui.ts` | mixed / keep | `src/tui/app/pages.ts:8` and `src/tui/design/**` use them; `ShellState`, `AdaptiveShell`, `layoutFor` (`src/tui/shell.ts:68,171,42`) are legacy-era only |

## 4. Data formats

| Format | Owner | Verdict |
|---|---|---|
| `config.yaml` | `src/config/paths.ts:16`, parsed by `src/config/schema.ts` | remove with the direct path |
| `clashtui.db` (YAML despite the name, "serde-compatible") | `src/config/paths.ts:17`, `src/config/state.ts:2,323` | remove — this is the old database read path |
| sing-box compatibility records | `src/config/state.ts:34,53,72,92,158,262,270,328` | remove — `mihomo-only-maintenance` REMOVED requirement |
| `core_override_config.yaml` | `src/config/paths.ts:18` | remove |
| `extensions/extensions.toml` | written never, read at `src/extensions/settings.ts:77,232,254` via `smol-toml` (`:11`) | **keep** |
| `instance.json` + `schemaVersion: 2` | `src/config/instance.ts:58`, `src/config/state-v2.ts:187,577-580` | keep — the v2 discriminator; `src/cli/run.ts:223` already uses its presence as the managed guard |

`src/config/state.ts` leaks three **types** into keepers, so they must be relocated
before the file goes: `CoreType` → `src/tui/theme.ts:10`, `CoreType`+`ProfileType` →
`src/config/profile.ts:15`, `ProxyProviderGroups` → `src/config/template/common.ts:10`.
Skipping this is a silent build break, not a cleanup.

Deployment protections the live spec requires (`mihomo-only-maintenance`
"Preserve deployment protections") live in `config/lock.ts`, `config/atomic.ts` and
`config/publish-lock.ts`, all of which have live consumers
(`src/daemon/assembly.ts:25`, `src/operations/store.ts:48`,
`src/extensions/snapshot.ts:11`, `src/setup/setup.ts:12`). The modules being removed
(`config/safety.ts`, `config/md5.ts`, `config/overrides.ts`) are reached **only** from
the legacy path — note that `src/daemon/app-router.ts:30` imports
`application/overrides.js`, a different module from `config/overrides.js`.

## 5. Module verdicts

**Mixed — edit at symbol level, never delete (5):** `src/cli/run.ts`
(`resolveRoot` 113-126, `start` 129-157, imports 15-24, the `directManagedAction`
guard 232-246, branches 294-367), `src/cli/model.ts` (legacy route blocks 291-352,
361-383, 391-412, `action:'tui'` 423, `--config-dir` 434), `src/cli/parse.ts`
(`isReadOnly` 605-628, whose only caller is `src/cli/run.ts:151`), `src/index.ts`,
`src/tui/shell.ts`.

**Legacy-only — delete (44 files):**
- `src/cli/commands/` (7): `managed-guard`, `mode-service`, `profile-list`,
  `profile-select`, `profile-update`, `runtime`, `update-unsupported` — reached only
  from `src/cli/run.ts:18-23`.
- `src/config/` (8): `install`, `schema`, `state`, `overrides`, `safety`, `md5`,
  `toml`, `index` — no value-import from any keeper.
- `src/config/template/` (5): `index`, `files`, `inline`, `mihomo`, `no-provider`.
  Consumers are `src/tui/files.ts:51`, `src/config/index.ts:137`,
  `src/cli/commands/profile-update.ts:16`, `src/extensions/plan.ts:13,22`,
  `src/profile/apply.ts:22` — all legacy. Nothing under `src/application/` or
  `src/daemon/` imports the template engine.
- `src/profile/` (3): `apply`, `ops`, `update`. The live profile engine is
  `src/application/{profiles,generation,publish,refresh}.ts`
  (`src/daemon/app-router.ts:16,25,26,35`), not these adapters.
- `src/extensions/` (4): `plan`, `stages`, `provider-txn`, `index`. Verified: the
  daemon's retained override pipeline is `src/application/generation.ts:54` which
  imports `applyScriptOverride`/`scriptHookPaths` from `extensions/script.js` and
  `applyMixin` from `extensions/mixin.js` **directly**; `applyStages` is called only
  at `src/extensions/plan.ts:287` and `src/profile/apply.ts:130`. So retiring
  `stages.ts` does not touch the retained script-override feature. The other 8
  extension modules stay.
- `src/tui/` (10): `index`, `app`, `files`, `proxies`, `status`, `connections`,
  `logs`, `service`, `settings`, `websocket`.
- barrels whose members all stay (3): `src/controller/index.ts`,
  `src/ipc/index.ts`, `src/service/index.ts` — only `src/index.ts:48,250,50` imports
  them.
- `src/migration/` (3): `legacy`, `plan`, `closure` — imported only by each other and
  `src/index.ts:91-93`.

**Keep (123):** everything under `src/daemon/`, `src/ipc/`, `src/core/`,
`src/operations/`, `src/service/`, `src/setup/`, `src/tui/app/`, `src/tui/design/`,
`src/tui/v2/`, the retained `src/extensions/` set, `src/application/` (18),
`src/config/{instance,state-v2,paths,json,atomic,ids,lock,process,publish-lock,profile,template/common}.ts`,
`src/cli/{v2,help,suggest,completion/*}.ts`, `src/cli.ts`, `src/main.ts`,
`src/exit.ts`, `src/version.ts`, `src/generated/build-info.ts`,
`src/controller/{client,http,basic-info,subscription,websocket}.ts`.

**Out of scope (8):** `src/radar/*` — a separate change, committed as `c49d5bb`.

**Flagged, deliberately not deleted:** `src/application/latency.ts` and
`src/application/mihomo-apply.ts` become unreachable once the legacy adapters go
(their only importers are `src/index.ts:80,70` and `src/profile/apply.ts:35`), but no
delta spec names them retired. `LatencyService` is superseded by the daemon's own
`runGroupTest` (`src/daemon/app-router.ts:244,296` via `testGroupDelay`), and
`runMihomoApply` is covered by `test/application-apply.test.mjs`. Deleting them is a
separate decision, recorded here so the next reader can make it with the evidence.

## 6. Tests, fixtures, baselines

Legacy-only (delete): `migration`, `state`, `fixtures-two-airports`, `profile-ops`,
`profile-update`, `install`, `cli-command-runtime`, `cli-profile-list`,
`cli-profile-select`, `cli-profile-update`, `tui-pages`, `tui-streams`,
`tui-settings-service`, `tui-files`; plus `test/fixtures/db-mutate-child.mjs:10` and
the `template-*` set (4 files, justified by §5).

Mixed (prune the legacy cases, keep the file): `config`, `cli-help`, `cli-errors`,
`cli-startup`, `cli-completion`, `cli-managed-guard`, `cli-parse`, `validate-plan`,
`tui-lifecycle`, `tui-boundaries`, `tui-isolation-audit`.

`test/helpers.mjs` stays but loses `readFixture` (`:19-24`), which only serves Rust
byte-parity captures; `isolatedProcessEnv` and `cli` are used by surviving tests.

Byte-parity inputs retired with them: `tests/baseline/cli/*` (151 files, reached only
through `readFixture`), `tests/baseline/store/*`, `tests/baseline/capture.sh:9`,
`tests/templates/mihomo/*`.

**No visual baseline is affected.** Every `test/fixtures/golden/*.txt` (~90) is
referenced only by tests classified keep (`tui-prototypes`,
`tui-daily-prototypes`, `tui-page-frames`, `tui-previews`, `tui-daily-previews`), so
this change needs no `CLASHTUI_UPDATE_GOLDEN=1` run and no golden may be rewritten.

## 7. Scripts, shell entrypoints, dependencies

- `scripts/install-linux.sh:5` — a bash wrapper that execs `install-linux.mjs`, with
  **zero** references in package.json, CI, docs or tests (verified by grep). This is
  the retired shell compatibility entrypoint task 1.3 names.
- `examples/mihomo-cli`, `examples/systemd/mihomo-cli-update.{service,timer}` — the
  `mihomo-cli` shell compatibility surface that
  `specs/management-interface/spec.md:35` REMOVES; referenced from
  `src/config/lock.ts:6`, `docs/CLI-USAGE.md:449`, `docs/EXTENSIONS.md:268`,
  `docs/PORTING.md:68` — those doc mentions must go with them.
- `scripts/{clean,gen-version,postbuild,install-linux,preview-tui,measure-linux,final-acceptance,resource-report}.mjs`
  all drive the current dist and stay. `postbuild.mjs:12-25` only chmods the two
  shebang'd entries; it never touches `files` or `bin`.
- `packages/clashtui/spike/` behind `package.json:35` `spike:ink` is migration-task
  debris, unreferenced by CI or docs.
- Dependencies: **none becomes removable.** `smol-toml` stays (`extensions/settings.ts:11`
  is a live reader, independent of the legacy `config/toml.ts:9`); `ink`/`react` stay
  for `src/tui/app` and `src/tui/design`; `yaml` stays for `src/extensions` and
  `src/application`. `docs/DEPENDENCIES.md:13` currently claims `smol-toml` is "Read by
  the legacy importer only" — that is factually wrong today and task 3.4 corrects it.

## 8. Sequencing constraints for task 1.2

1. Relocate `CoreType`, `ProfileType`, `ProxyProviderGroups` out of `config/state.ts`
   before deleting it (§4).
2. Prune `src/cli/model.ts` routes and `src/cli/run.ts` branches before pruning
   `src/index.ts`, so help/completion stay consistent mid-edit.
3. Delete the barrel files (`controller/index`, `ipc/index`, `service/index`) only
   after `src/index.ts` stops re-exporting them, converting those exports to the
   concrete modules.
4. `docs/` internal links all resolve today (zero pre-existing breakage), so every
   broken link found after task 1.4 is one this change introduced — deletion set and
   link repair must be reviewed together.

## 9. Corrections found while implementing task 1.2

The audit above was wrong on three points. Each is recorded here rather than
silently rewritten, because the §5 deletion list is what later tasks cite.

1. **`mode.*` is not legacy.** `src/cli/v2.ts:73-83` implements `mode.query`,
   `mode.rule`, `mode.direct` and `mode.global` as IPC requests, and
   `src/cli/run.ts:247-253` already routed them to `runV2` whenever an instance was
   selected. The `MODE_COMMAND` block (`src/cli/model.ts:391-401`) therefore stays,
   managed-only; §2 lists it among legacy actions only because the old dispatch
   reached it through `start()`. Same for `profile.list` (`src/cli/v2.ts:84`).
2. **`src/service/index.ts` was a legacy implementation, not a barrel.** It defined
   `serviceOperation`/`restartService`/`stopService`/`startService` on
   `config/schema.js`'s `CoreServiceConfig` (§5 treated it as "barrels whose members
   all stay"). Consequence: `test/service.test.mjs` is **legacy-remove**, not keep.
   The v2 service surface is `src/service/units.ts` + `src/service/background.ts`,
   which never imported it.
3. **Retired options that only existed for the direct path.** `--name-only`,
   `profile list --type`, `--config-dir` and `--load-theme-realtime` have no reader
   anywhere in `src/` (verified by grep), so they left with the model prune.
   `--verbose` (`src/cli/model.ts`) is also unread, but that is a pre-existing gap
   rather than legacy ownership, so it was **kept** — dropping `-v` is outside these
   tasks and would silently break caller scripts.

Two new facts worth keeping: `configPaths()`, `CONFIG_FILE`, `DATA_FILE` and
`CORE_OVERRIDE_FILE` in `src/config/paths.ts` lost every in-`src` caller with this
deletion (`ConfigPaths` survives as a type, used at `src/config/profile.ts:14`),
while `resolveConfigDir` survives because `src/daemon/main.ts:13,31` calls it — so
task 1.3 prunes the former and must not touch the latter. After task 1.2 the build
drops from 181 to 138 `dist` modules and `test/cli-managed-only.test.mjs` asserts
both the refusal surface and that no run writes a legacy file.


## 10. Task 1.3 outcome

`test/forwarder.test.mjs` was also legacy (it only exercised
`examples/mihomo-cli`), and the PTY tour needed more than a deletion:
`normal_exit`/`error_state`/`sigterm_exit` asserted debug markers the retired TUI
emitted (`PAGE:Status`, `SIZE:120x40`), and `Session.initialize` built its fixture
tree by calling the retired `clashtui profile update --all`. `test/tui-pty.py` now
drives the shipped path through `test/fixtures/managed-pty-app.mjs`, which seeds a
schema-v2 instance, starts the real daemon on its control socket and execs
`dist/cli.js` on the PTY's stdio — so alternate-screen/raw-mode restoration is once
again proven end to end rather than only in-process.

Result: 22 test files removed, 8 pruned onto surviving routes, 2 added. Suite went
977 → 801 tests, all passing, none skipped. No golden was touched.

Two honest gaps this produced, neither of which a task authorizes closing:
- The parser's `requires` branch has no product subject left (`profile select --json`
  was its only user), so it is now covered only structurally by the model walk.
- `configPaths`, `CONFIG_FILE`, `DATA_FILE`, `CORE_OVERRIDE_FILE` and
  `config/profile.ts`'s `ConfigPaths` readers lost every in-`src` caller but remain
  exported. `resolveConfigDir` genuinely survives (`src/daemon/main.ts:31`), so this
  is residue around a live function rather than a retired one; deleting it is a
  separate decision.

## 11. Corrections found while implementing tasks 2.3–2.4

Task 2.2's "resumes safely after interruption" was proven only in-process: the
coordinator test reuses one `SetupCoordinator`, whose `newInstanceId` is a fixed
function, so the identity the plan generates always matches the one already on
disk. Real resume is a **new process with a new random id**, and
`SetupService.planNew` then throws `already_initialized` — setup could not
continue after an interruption at all.

Fixed in `src/setup/coordinator.ts`: the target directory's own `instance.json`
decides the identity (`plannedInstanceId`), and a request that disagrees with the
record (`recordedDifferences`: user, backend, service names, controller, mixed
port) becomes a blocker with the instance step `blocked`, so a rerun can never
rewrite an existing instance. Both behaviors are mutation-verified.

Also found while routing the entry path (task 2.3): with a valid `instance.json`
and no running manager, bare `clashtui` escaped a raw `ENOENT …/control.token`
stack trace from `runAppTui`. `src/cli/run.ts` now probes the control token before
launching and prints the reason plus the exact `daemon start` command (exit 1).

Retired-file handling (task 2.4) split into two scopes after a test caught an
over-block: `findLegacyArtifacts` (old config root + a candidate dir) is the
*reporting* view the wizard prints, while only `legacyArtifactsIn(target)` blocks
a plan. Retired files elsewhere on the host must not stop a setup that targets a
separate directory.

Still open, deliberately not absorbed into this change:

- `src/daemon/main.ts:24-37` still accepts `--config-dir=` and falls back to
  `resolveConfigDir`, i.e. the retired XDG root, when no `--instance=` is given.
  `clashtui` itself refuses `--config-dir`, so it is reachable only by running the
  daemon binary by hand. Tightening it changes the daemon contract
  (`management-interface`), which is outside tasks 1.2–2.4.
