# Pitfalls: mistakes already made, and the rules they imply

This file records only the traps we are likely to hit **again**. Every entry must
be checkable from the repository itself. New entries follow the same shape:

```
### <one-line symptom>
- **Symptom**: what a user or a test sees
- **Cause**: the real break in the code or the process
- **Rule**: what to do before the next change
- **Evidence**: file:line / test name / commit
```

Do not put one-off logs or tool output here; those belong in commit messages and
in agent memory.

---

## Assembly and optional dependencies

### An optional dependency that nothing wires fails silently
- **Symptom**: one field never changes value (`override preview` reported
  `validated: false` forever) while every route-level test stayed green.
- **Cause**: `AppRouterDeps.validate` and `RefreshScheduler.deps.validate` are
  **optional** parameters, and `production.ts` supplied neither. "Nobody called
  it" and "calling it failed" became indistinguishable.
- **Rule**: when a service gains an optional dependency, supply it in the
  production assembly **and** add an assembly-level test asserting it is there
  (not just a route test with a fake dependency injected). Watch the wrapper that
  rebuilds the returned object (`production.ts` returns `{dispatch, ...}`); that
  is where optional probes get dropped — see how `coreStatus` is handled.
- **Evidence**: `packages/clashtui/src/daemon/production.ts` (`const validate =
  runtime.check`); `packages/clashtui/test/daemon-override-preview-validation.test.mjs`
  (the "production assembly" case); commit `58fac42`.

### The wrapper that rebuilds an object drops fields
- **Symptom**: `/v1/status` always reported `unknown`/`null` while the activation
  plan built from the same source reported `running`.
- **Cause**: `createProductionApplication` re-listed the fields it returned by
  hand and omitted an optional probe.
- **Rule**: when adding an optional probe, update the wrapper and its assembly
  test together; only a real instance exposes this class of defect.
- **Evidence**: commit `c24fbdd`; `packages/clashtui/test/daemon-core-version.test.mjs`.

---

### A probe whose default never executes passes every unit test
- **Symptom**: `detectHost()` reported `missing: npm` and `SetupCoordinator`
  reported no conflicting owner on **every** machine, because the fallbacks were
  `async () => ({ code: 1, stdout: '' })` — a stub standing in for a command. The
  first-run wizard therefore declared every supported host unsupported, and a
  foreign active unit would have been registered over.
- **Rule**: a production default must actually run the command
  (`runCommand`/`spawnSync`); tests inject seams, so a seam-only test cannot see
  this. Every assembly change needs a test that exercises the default with **no
  seams**, in a child process with fake executables on `PATH`.
- **Evidence**: `packages/clashtui/test/setup-default-probes.test.mjs`, found by
  the clean-Ubuntu container review on 2026-12-10.

### Help must not advertise a verb with no handler
- **Symptom**: `clashtui --help` listed `setup  explicit new-instance setup`, but
  the route needed an already-managed instance, so `setup new` could never create
  the first one; the same file still mapped `v2.setup.new` and `v2.migrate.*` to
  daemon paths that do not exist.
- **Rule**: a model entry is a promise. Delete the verb, or wire and test it.
  Check `--help` against what is reachable, not against the model file.
- **Evidence**: `packages/clashtui/src/cli/model.ts` (verb removed),
  `packages/clashtui/src/cli/v2.ts` (orphan routes removed).

### A unit file and the program it starts must be tested together
- **Symptom**: setup rendered `ExecStart=… main.js --instance <DIR>` while both the
  CLI and the daemon accept only `--instance=<DIR>`, and the daemon understood only
  `--config-dir=`. Every unit this release registers would have managed the
  **retired** config root. Text assertions on the staged unit passed regardless.
- **Rule**: parse the generated `ExecStart=` and run the built program with those
  exact arguments; assert it names the directory it was given.
- **Evidence**: `packages/clashtui/test/daemon-instance-root.test.mjs`.

### An ES module version guard cannot rely on import order
- **Symptom**: under Ubuntu's stock `/usr/bin/node` (18.19), the installed CLI died
  with `SyntaxError: Invalid regular expression flags` from inside `string-width`.
  Node links and parses an ES module's whole **static** graph before any module
  body runs, so a guard imported first never executed.
- **Rule**: check the floor in a dependency-free module, then reach the real graph
  with `await import()`. Entry points only — a library import still parses the graph.
- **Evidence**: `packages/clashtui/src/runtime-guard.ts`, `src/cli.ts`.

## State and storage format

### Adding a field to state means bumping schemaVersion
- **Symptom**: after writing a new field, rolling back to the previous build
  cannot read the state at all (it errors instead of degrading).
- **Cause**: the `state/current.json` parser uses
  `expectObject(value, where, allowedKeys)`, which **rejects unknown keys**.
- **Rule**: only business-authoritative state (which version is live) belongs in
  state. Policy and preference data goes to a sidecar (e.g.
  `profiles/<id>/assets/follow.json`). If the state shape really must change,
  bump `schemaVersion` and ship a migration — never sneak in an optional key.
- **Evidence**: `packages/clashtui/src/config/state-v2.ts` (`parseOverride`);
  `openspec/changes/archive/2026-12-01-follow-override-source/design.md` (D1).

### Content-addressed assets must be idempotent
- **Symptom**: re-importing the same script erased the source path recorded by the
  earlier import.
- **Cause**: `importAsset` rewrote the manifest unconditionally, so a later import
  without an `origin` overwrote the previous one.
- **Rule**: if the `assetId` already exists, return it **as is** and rewrite
  nothing; only the first write records `origin`.
- **Evidence**: `packages/clashtui/src/application/overrides.ts` (`existingAsset`,
  and the comment above `importAsset`); commit `ab49968`.

---

## Collection and upstream identity

### Redirects make an upstream rename invisible
- **Symptom**: a tracked repository was renamed upstream, yet every collection
  run still returned HTTP 200 and looked healthy; the configured `owner/name`
  no longer exists anywhere.
- **Cause**: GitHub serves permanent redirects from the old name, and the API
  follows them — `repos/<old-name>` answers with the **new** repository's
  metadata. Checking only for 2xx cannot distinguish "source is fine" from
  "source was renamed". Real instances: `mihomo-party-org/mihomo-party` →
  `mihomo-party-org/clash-party`, `nelvko/clash-for-linux-install` →
  `nelvko/clashctl`.
- **Rule**: whenever upstream is tracked by repository full name, compare the
  returned `full_name` with the configured value (case-insensitively), record
  the mismatch in the collected data, and report it — never silently adopt the
  new name.
- **Evidence**: `packages/clashtui/src/radar/collect.ts` (`renamed = fullName
  !== null && fullName.toLowerCase() !== spec.repo.toLowerCase()`);
  `packages/clashtui/test/radar-collect.test.mjs`
  ("a renamed repository is reported, not silently followed").

---

## Errors and reporting

### `[object Object]` where a diagnostic belongs
- **Symptom**: a failure result carried `[object Object]` instead of the core's
  message.
- **Cause**: publish failures are `{code, message}` **objects**, and `messageOf()`
  used `String(error)` on them.
- **Rule**: every place that turns `unknown` into a message must prefer
  `.message`, then fall back to `.code`, and its test must assert
  `doesNotMatch(/object Object/)`.
- **Evidence**: `packages/clashtui/src/application/refresh.ts` (`messageOf`);
  `packages/clashtui/test/override-follow.test.mjs`.

### A conclusion must come from evidence, never from an assumed owner
- **Symptom**: `clashtui daemon stop` printed `stopped` and exited 0 while the
  manager kept serving (`systemctl stop` on an inactive unit succeeds and touches
  nothing).
- **Cause**: the command trusted "the unit I control is the one serving", but the
  manager had been started by hand.
- **Rule**: before acting, probe who is actually serving (the control socket's
  `pid`) and what the backend owns (`systemctl show -p MainPID`). When they
  disagree, refuse with both PIDs and **do not** run the action. Related: a health
  check proves the API answers, not that the configuration is correct.
- **Evidence**: `packages/clashtui/src/cli/v2.ts` (`servingManagerPid`,
  `controlManager`); two cases in `packages/clashtui/test/cli-ipc.test.mjs`;
  commit `e5c12f2`.

### Three pieces of evidence cannot be collapsed into one field
- **Symptom**: a preview showed `fully validated: no`, yet read as a pass, because
  the candidate that was checked excluded the bound script.
- **Cause**: with `runScript: false`, `buildGeneration({script: null})` runs and
  the `<core> -t` check covers a candidate **without** the script.
- **Rule**: report "did the script run", "did the core pre-check", and "is it
  fully validated" separately; when the script was skipped, print
  `core check: passed (script not run)`.
- **Evidence**: `packages/clashtui/src/application/override-preview-text.ts`;
  `packages/clashtui/test/tui-override-preview-text.test.mjs`.

---

## TUI and visual baselines

### Golden frames are never regenerated silently
- **Symptom**: a layout change turns a test red, and re-running the golden update
  makes it green — replacing a baseline a human approved.
- **Cause**: `npm test` and "update the baseline" share one entry point.
- **Rule**: goldens change only through the explicit command
  (`CLASHTUI_UPDATE_GOLDEN=1 node --test test/tui-prototypes.test.mjs`), and
  visual baselines are the **user's** approval to give. When adding UI, prefer
  rendering a new row only while the relevant state is present, so approved
  frames stay byte-identical.
- **Evidence**: the `UPDATE` branch in
  `packages/clashtui/test/tui-prototypes.test.mjs`;
  `packages/clashtui/test/tui-follow-line.test.mjs` (the follow row appears only
  when following is enabled).

### A PTY byte stream is not the final screen
- **Symptom**: grepping the concatenation of several repaints suggests a field is
  absent while the screen shows it.
- **Cause**: Ink repaints only changed lines; the raw stream contains both
  overwrites and leftovers.
- **Rule**: PTY assertions must first **replay** the output into a screen (cursor
  moves, line clears, wide characters) and then judge the final frame; the
  `Session`/`V2Session` helpers in `packages/clashtui/test/tui-pty.py` do this.
- **Evidence**: `packages/clashtui/test/tui-pty.py`;
  `packages/clashtui/test/tui-lifecycle.test.mjs`.

### A measured frame is visible cells, never escape bytes
- **Symptom**: a test that guards the shell's width passes in CI and in a pipe,
  but fails during `git push` from a terminal with
  `120x36 line is 141 cells: " \u001b[1m> profiles…"`.
- **Cause**: `node --test` exports `FORCE_COLOR=1` into the test child when the
  runner's own stdout is a TTY, so Ink paints SGR, and `displayWidth()` counts
  `[`, digits and `m` as cells (only `ESC` is zero width) — 22 phantom cells on
  that 119-cell line.
- **Rule**: strip SGR before measuring or comparing a painted frame
  (`stripAnsi` / `normalizeFrame` in `test/fixtures/tui-fixture.mjs`). Do not
  "fix" the assertion by forcing color off — the styled frame is the one a user
  sees.
- **Evidence**: `packages/clashtui/test/tui-v2-regressions.test.mjs` strips in
  `frame()`; reproduced with `FORCE_COLOR=1 node --test
  test/tui-v2-regressions.test.mjs` and under `script -qec "node --test …"`,
  green without the variable.

---

## Tests and live acceptance

### Isolated instances must be 0700
- **Symptom**: publish against an isolated instance fails with
  `private directory … has mode 775; expected 0700`.
- **Cause**: `mkdtempSync` leaves group-readable bits under some umasks, and the
  storage layer requires private directories.
- **Rule**: after creating an instance directory in a script, `chmod 0700` it
  (including `runtime/`).
- **Evidence**: `packages/clashtui/src/config/instance.ts` (the `ensurePrivateDir`
  error text).

### Never let an "isolated" instance reach the real core
- **Symptom**: a live acceptance script reloads the real proxy configuration.
- **Cause**: `createMihomoPublishRuntime`'s health/reload use the controller
  address recorded in the instance; an isolated instance that copies the real
  port connects to the real controller.
- **Rule**: either use a fake controller, or reuse only `validateCandidateFile`
  (the real `<core> -t`) with stubbed `reload`/`health`.
- **Evidence**: the acceptance script written for `wire-core-validation` (a
  throwaway under `/tmp`, not committed).

### Prove that removing the fix turns the test red
- **Symptom**: a new test is green whether or not the fix is present (it tests
  itself).
- **Rule**: do at least one **mutation check** — temporarily remove the fix, watch
  the target test fail, restore it. Two real cases: removing the router's
  `validate`, and removing the wrapper's `validate` field.
- **Evidence**: the implementation record in commit `58fac42`;
  `packages/clashtui/test/daemon-override-preview-validation.test.mjs`.

### Child processes need a scrubbed environment
- **Symptom**: 15 CLI tests suddenly read the real `~/.clashtui`, or requests are
  hijacked by `http_proxy`.
- **Rule**: every spawned process in tests goes through `isolatedProcessEnv()`,
  which deletes all `CLASHTUI_*` and case-insensitive `*_proxy` variables.
- **Evidence**: `packages/clashtui/test/helpers.mjs:31`.

---

## Git and operations discipline

### `git add -A` is banned in a shared workspace
- **Symptom**: one `git add -A` swept another parallel session's 14 uncommitted
  changes and 7 scratch scripts into an unrelated commit.
- **Rule**: stage **explicit paths only** (`git add <file> ...`); keep scratch
  scripts in `.git/info/exclude` (local, never committed); re-read
  `git status --porcelain` before committing.
- **Evidence**: this repository's incident on 2026-11-30 (`git log` still shows
  the `git reset --soft` recovery) and the probe-script list in
  `.git/info/exclude`.

### Confirm the installed version string is clean
- **Symptom**: an installed build reads `0.3.2-<sha>-dirty` because it captured
  in-flight changes from the shared workspace.
- **Rule**: `clashtui --version` must not contain `-dirty`; the installer builds
  from the working tree, so make sure the tree holds only this change first.
- **Evidence**: `packages/clashtui/scripts/install-linux.mjs`;
  `packages/clashtui/scripts/gen-version.mjs` (run by `npm run build`).

### Do not use `pgrep -f | head -1` to decide whether a process is alive
- **Symptom**: `pgrep -f "daemon/main.js"` matches the current shell's own argv
  (the command string contains that substring), which looks like a second process.
- **Rule**: use `pgrep -af` and read the full command line, or
  `ps -o pid,ppid,args -p`.
- **Evidence**: the manager-ownership investigation on 2026-12-01.
