# CLI usage: the managed instance

> **Scope:** the supported CLI surface is Mihomo on Linux, and every command
> speaks to a *managed instance* through its daemon. There is no config root,
> no `clashtui.db`, no direct config writer and no sing-box path: a retired
> command is refused by name and names the managed command that replaced it
> (see [Retired commands](#retired-commands)).

## Selecting an instance

Every managed command needs an instance root, given as a global option before
the command or through the environment:

```bash
clashtui --instance=/srv/clashtui status --json
CLASHTUI_INSTANCE=/srv/clashtui clashtui status --json
```

`--instance=<DIR>` requires the equals sign. A directory without
`instance.json` is never initialised, repaired or replaced: a managed command
reports `no managed instance at <DIR>; run an explicit setup first`, and the TUI
reports `<DIR> is not a managed instance; run setup first.` (exit `2`). Without
an instance at all, a managed command exits `2` and says
`a v2 command needs --instance=<DIR> or CLASHTUI_INSTANCE`.

`clashtui` with no subcommand opens the managed TUI for the selected instance.
With no instance selected and no managed default, it runs the guided first-run
setup instead, which changes nothing until the reviewed plan is confirmed.

## What the CLI never does

- The CLI itself never resolves, creates or writes the retired direct-write
  config root, `config.yaml` or database; `--config-dir` was removed with that
  tree. The production daemon owns the private v2 YAML at
  `${XDG_CONFIG_HOME}/clashtui/clashtui.yaml` (when `XDG_CONFIG_HOME` is
  absolute), otherwise `${HOME}/.config/clashtui/clashtui.yaml`.
- It never imports an old install: profiles are added one by one with
  `profile add`.
- It never writes business state, a controller config or a lock file itself —
  those belong to the daemon.
- It never restarts or stops the core implicitly: core and service verbs are
  explicit commands.

## Global options

| Option | Meaning |
| --- | --- |
| `--instance=<DIR>` | managed instance root (or `CLASHTUI_INSTANCE`) |
| `-v`, `--verbose` | repeatable verbosity counter |
| `--version` | git-stamped full version, e.g. `clashtui 0.3.2-<sha>[-dirty]` |
| `-V` | plain package version |
| `--help`, `-h`, `help [COMMAND]` | command help; help and version exit before any instance work |
| `--generate-shell-completion[=<SHELL>]` | print a completion script and exit |

Shell completion is generated from the same command model as help and parsing:

```bash
clashtui --generate-shell-completion=bash
clashtui --generate-shell-completion=zsh
clashtui --generate-shell-completion=fish
```

With no value the shell is detected from `$SHELL`. Completion output goes to
stdout; stderr carries `Target Shell is <shell>` or `Detected Shell is <shell>`
followed by `generate completion success`. No file is created.

## Output and exit codes

`--json` prints exactly one schema-v1 envelope:

```json
{ "schemaVersion": 1, "ok": true, "data": {} }
```

A failure prints `{"schemaVersion":1,"ok":false,"error":{"code","message"}}` on
stdout and `Error: <message>` on stderr. Without `--json` the human output is a
short summary (the override preview uses the same renderer as the TUI dialog).

| Status | Meaning |
| --- | --- |
| 0 | success, or an accepted operation |
| 1 | known business failure (`failed*`, `interrupted`, `state: failed`) |
| 2 | usage error, including a retired command and an unmanaged instance |
| 3 | the result needs verification (`outcome_unknown`, `recovery_required`) |
| 4 | daemon unavailable, unauthorized, protocol mismatch, IPC timeout, invalid response, `needs_administration`, `manager_not_managed` |

An accepted mutation returns an operation; query it instead of re-submitting it
with a new operation ID after a timeout.

## Reading the instance

```bash
clashtui --instance=/srv/clashtui status --json
clashtui --instance=/srv/clashtui doctor --json
clashtui --instance=/srv/clashtui doctor --network --json
clashtui --instance=/srv/clashtui ip --json
clashtui --instance=/srv/clashtui proxy --json list
clashtui --instance=/srv/clashtui proxy --json test --group PROXY
clashtui --instance=/srv/clashtui proxy --json select --group PROXY --node alpha-1
clashtui --instance=/srv/clashtui operations --json list
clashtui --instance=/srv/clashtui operations --json show --id op_7d3a
clashtui --instance=/srv/clashtui operations --json wait --id op_7d3a
clashtui --instance=/srv/clashtui operations --json cancel --id op_7d3a
```

- `status` reports daemon, core, scheduler and active-profile state.
- `doctor` is read-only; `--network` is the only check that leaves the machine.
- `ip` checks the exit IP through the explicit proxy; `--direct` also compares a
  direct result.
- `proxy test` is a bounded latency test and never selects a node;
  `proxy select` is the only command that changes the selection.
- `--no-wait` (see below) is accepted for proxy tests and returns an operation.

## Profiles

```bash
clashtui --instance=/srv/clashtui profile list --json
clashtui --instance=/srv/clashtui profile show --name alpha --json
clashtui --instance=/srv/clashtui profile add --name alpha --url https://example.invalid/sub
clashtui --instance=/srv/clashtui profile add --name local --file ./alpha.yaml
clashtui --instance=/srv/clashtui profile use --name alpha
clashtui --instance=/srv/clashtui profile refresh --name alpha --no-wait
clashtui --instance=/srv/clashtui profile remove --name alpha
```

`profile use` switches to a saved generation through the daemon; the activation
plan describes the impact and is never used as the status source.
`profile refresh --no-wait` returns after the operation is accepted.

## Settings and schedule

```bash
clashtui --instance=/srv/clashtui settings --profile prof_2f9c --json show
clashtui --instance=/srv/clashtui settings --profile prof_2f9c --json set --key mode --value global
clashtui --instance=/srv/clashtui settings --profile prof_2f9c --json reset --key mode
clashtui --instance=/srv/clashtui schedule --profile prof_2f9c --json show
clashtui --instance=/srv/clashtui schedule --profile prof_2f9c --json set --interval 21600
clashtui --instance=/srv/clashtui schedule --profile prof_2f9c --json disable
```

Options that belong to a command family (`--json`, `--profile`) go **before**
its subcommand, so the shape is `override --profile <ID> --json import …` with
`<ID>` the profile ID that `profile list` prints. Without `--profile` the
active profile is targeted. The interval is 300..604800 seconds. Schedule edits
carry the state revision they were based on, so a late edit is rejected instead
of applied on top of a newer state.

Profile add/remove, settings, schedule, selection, and profile-use changes are
saved by the daemon to the same private `clashtui.yaml` through an atomic,
digest-checked write. The daemon reports external YAML reconciliation errors
without replacing the last known-good generation. See
[Storage layout](STORAGE-LAYOUT.md#user-yaml-schema-v1) for the strict
schema and a sanitized example.

## Overrides

```bash
clashtui --instance=/srv/clashtui override --profile prof_2f9c --json list
clashtui --instance=/srv/clashtui override --profile prof_2f9c --json import --kind plain --file override.yaml
clashtui --instance=/srv/clashtui override --profile prof_2f9c --json import --kind script --file ~/pkg/override.mjs --follow
clashtui --instance=/srv/clashtui override --profile prof_2f9c --json follow --file ~/pkg/override.mjs
clashtui --instance=/srv/clashtui override --profile prof_2f9c --json unfollow
clashtui --instance=/srv/clashtui override --profile prof_2f9c --json use --asset DIGEST
clashtui --instance=/srv/clashtui override --profile prof_2f9c --json disable
clashtui --instance=/srv/clashtui override --profile prof_2f9c --json preview --run-script
```

- `import --follow` records the absolute source path and enables following in
  one step; `follow` enables it for an already-bound asset that recorded an
  origin (`invalid_request` otherwise); `unfollow` stops re-reading while
  keeping the bound copy.
- While following, **each generation** re-reads that path: unchanged content
  reuses the bound asset, changed content is first registered as a new managed
  asset, and the binding moves only if the generation validates and publishes.
  There is no file watcher — the change lands on the next refresh.
- `preview` reports three separate pieces of evidence: whether the script ran
  (`scriptExecuted`), whether the daemon's core accepted the candidate
  (`validated`, a real `<core> -t` run in an isolated temp dir), and whether
  the candidate is therefore fully validated (`fullyValidated`). A candidate
  the core rejects fails the preview; it does not return a summary with
  `validated: false`. Without `--run-script` the bound script is not executed.

## Mode

```bash
clashtui --instance=/srv/clashtui mode --json
clashtui --instance=/srv/clashtui mode --json rule
clashtui --instance=/srv/clashtui mode --json direct
clashtui --instance=/srv/clashtui mode --json global
```

Setting the mode changes the running core only; the saved profile and the
managed state are untouched, so a later activation can reset it.

## Core maintenance

```bash
clashtui --instance=/srv/clashtui core --json status
clashtui --instance=/srv/clashtui core --json install --channel stable
clashtui --instance=/srv/clashtui core --json update
clashtui --instance=/srv/clashtui core --json rollback
```

`install` accepts `--channel stable` or `--channel alpha` and installs a
digest-verified official core with the candidate config pre-checked; `update`
stays inside the saved channel; `rollback` returns to the recorded previous
core. A failed install or update reports what was verified and what was not —
a partial result is never reported as a complete success.

## Services

```bash
clashtui --instance=/srv/clashtui service status --json
clashtui --instance=/srv/clashtui service start
clashtui --instance=/srv/clashtui service run
clashtui --instance=/srv/clashtui service install --json
clashtui --instance=/srv/clashtui service remove --json
clashtui --instance=/srv/clashtui daemon status --json
clashtui --instance=/srv/clashtui daemon start
clashtui --instance=/srv/clashtui daemon stop
```

- `service …` acts on the **core unit**; `daemon …` acts on the resident
  **manager**.
- `service run` is for an instance whose `instance.json` has backend
  `external`. It supervises the manager and Mihomo together in the foreground;
  interactive `clashtui` starts it detached on demand, while a reboot startup
  entry can call this command directly. It refuses native-backend instances and
  duplicate owners. If the old launcher exited but left its manager behind, it
  replaces that manager only after authenticating the instance socket and
  verifying the exact manager command line, and only when no managed core is
  running. It refuses to signal a live core or an ambiguous manager.
- For an external instance, `service status` reads the private launcher record;
  `service install` and `service remove` print the entry change for the operator
  and never edit the environment's startup configuration.
- On systemd/OpenRC instances, `daemon start|stop` are local native-unit
  actions, not IPC requests: a manager cannot start or stop itself over its own
  control socket. Stopping the manager leaves the independent core running.
- An external instance runs manager and core as a pair; it does not support
  stopping only the manager. `service status --json` reports the launcher PID;
  send that PID `SIGTERM` to stop both.
- If external startup fails, inspect `<instance>/run/startup.log` and
  `service status --json`. An ambiguous manager or live managed core is left
  untouched; identify and stop its owning process or startup entry before
  retrying.
- Native `daemon start|stop` refuse when the serving manager is not the unit:
  an inactive unit would otherwise stop "successfully" while a hand-started
  manager kept serving. When the socket answers with a PID the unit does not
  own, the command exits `4` with both PIDs and the exact process to stop.
- `service remove` unregisters the core unit and keeps the instance data.

## Retired commands

These names are gone from the command model, so they are absent from `--help`
and from shell completion, and each one is refused with the managed replacement
instead of an "unknown command":

| Retired | Why | Use instead |
| --- | --- | --- |
| `profile select` | profile switching writes through the daemon | `profile use --name=<NAME>` |
| `profile update` | subscription refresh writes through the daemon | `profile refresh [--name=<NAME>]` |
| `service restart` | the direct service writer is retired | restart the core from the TUI System page; external instances keep it under the `service run` supervisor |
| `service stop` | the old direct service writer is retired | native backend: `daemon stop` or `service remove`; external backend: send `SIGTERM` to the `service run` entry |
| `update clashtui` | the package is not self-updating | the installer of the release channel, then `clashtui --version` |
| `update mihomo` | core maintenance is instance-scoped and verified | `core update [--channel=stable|alpha]`, `core rollback` to reverse it |
| `migrate plan|apply|resume` | this release only creates fresh managed instances | `profile add (--url=<URL>|--file=<FILE>)` |
| `--config-dir` | the direct config root no longer exists | `--instance=<DIR>` or `CLASHTUI_INSTANCE` |

No legacy config or database is read, written or deleted by any of them.

## Related documents

- [INSTALL-LINUX.md](./INSTALL-LINUX.md) — install, guided first-run setup,
  upgrade, rollback, service removal
- [TUI-GUIDE.md](./TUI-GUIDE.md) — the seven pages, keys and terminal behavior
- [DAEMON-PROTOCOL.md](./DAEMON-PROTOCOL.md) — IPC envelopes, operation IDs and
  the recovery gate
- [DIAGNOSTICS.md](./DIAGNOSTICS.md) — latency, exit IP and read-only doctor
