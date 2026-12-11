# Documentation index

**Scope of the shipped product:** Mihomo on Linux, run as a *managed instance*
through the `clashtui` CLI/TUI and its per-instance daemon. sing-box, the legacy
direct-write config tree (`config.yaml`, `clashtui.db`) and the old migration
commands are retired: they are neither read, written, nor imported. OpenRC and
systemd are both supported service backends; macOS and Windows are not release
targets.

## Install, run, recover

| Document | Purpose |
| --- | --- |
| [INSTALL-LINUX.md](./INSTALL-LINUX.md) / [INSTALL-LINUX_ZH.md](./INSTALL-LINUX_ZH.md) | Install, guided first-run setup, upgrade, rollback, service removal |
| [DEPLOY-RECOVERY.md](./DEPLOY-RECOVERY.md) | Transactional deploy, failure statuses, manual recovery |
| [RELEASE.md](./RELEASE.md) / [RELEASE_ZH.md](./RELEASE_ZH.md) | CI, clean public snapshot, tag validation and release assets |
| [OPERATIONS.md](./OPERATIONS.md) / [OPERATIONS_ZH.md](./OPERATIONS_ZH.md) | Service modes, profiles, refresh and core maintenance |

## Using the product

| Document | Purpose |
| --- | --- |
| [getting_started_en.md](./getting_started_en.md) / [getting_started_zh.md](./getting_started_zh.md) | First session: instance, core, subscription, pages |
| [TUI-GUIDE.md](./TUI-GUIDE.md) | Seven pages, keys, layouts and terminal behavior |
| [CLI-USAGE.md](./CLI-USAGE.md) | Managed commands, JSON envelopes, exit codes |
| [DIAGNOSTICS.md](./DIAGNOSTICS.md) / [DIAGNOSTICS_ZH.md](./DIAGNOSTICS_ZH.md) | Latency, exit IP, port/TUN errors and read-only doctor |
| [EXTENSION-HOOKS.md](./EXTENSION-HOOKS.md) | Current script override, mixin and snapshot model |

## Contracts and data

| Document | Purpose |
| --- | --- |
| [V2-DATA-MODEL.md](./V2-DATA-MODEL.md) | Instance, state, generation and runtime layout |
| [STORAGE-LAYOUT.md](./STORAGE-LAYOUT.md) | Managed directory, permissions, backups |
| [DAEMON-PROTOCOL.md](./DAEMON-PROTOCOL.md) | Manager IPC, envelopes, operation IDs, recovery gate |
| [PROFILE-FORMATS.md](./PROFILE-FORMATS.md) / [PROFILE-FORMATS_ZH.md](./PROFILE-FORMATS_ZH.md) | Supported Mihomo profile sources and candidate generation |
| [LOCK-CONTRACT.md](./LOCK-CONTRACT.md) | Cross-process lock protocol |
| [PROCESS-RUNNER.md](./PROCESS-RUNNER.md) | Child process caps, diagnostics and redaction |
| [DEPENDENCIES.md](./DEPENDENCIES.md) | Runtime and build dependencies |

## Interface design

| Document | Purpose |
| --- | --- |
| [UI-CONVENTIONS.md](./UI-CONVENTIONS.md) | Components, tokens, colour and PTY acceptance |
| [UI-REDESIGN-REVIEW.md](./UI-REDESIGN-REVIEW.md) | Approved English page review |
| [UI-DAILY-REVIEW.md](./UI-DAILY-REVIEW.md) | Approved Chinese daily-console review |
| [ui-previews/](./ui-previews/) | Rendered preview evidence for both page sets |

## Contributing

| Document | Purpose |
| --- | --- |
| [../AGENTS.md](../AGENTS.md) | Working rules for this repository |
| [DEVELOPMENT.md](./DEVELOPMENT.md) / [DEVELOPMENT_ZH.md](./DEVELOPMENT_ZH.md) | Source layout, build/test/package and daemon entry |
| [development_conventions.md](./development_conventions.md) | Style and structure conventions |
| [PITFALLS.md](./PITFALLS.md) | **Required reading** — mistakes already made, with evidence |

## Acceptance evidence

| Document | Purpose |
| --- | --- |
| [FINAL-ACCEPTANCE.md](./FINAL-ACCEPTANCE.md) | Clean-install CLI/TUI acceptance record |
| [ACCEPTANCE-MAP.md](./ACCEPTANCE-MAP.md) | v2 capability/UI acceptance map and explicit gaps |
| [SERVICE-ACCEPTANCE.md](./SERVICE-ACCEPTANCE.md) | Static/systemd sandbox service evidence (not production) |
| [MEASUREMENTS.md](./MEASUREMENTS.md) | Reproducible Linux size/cache/build measurements |
| [RESOURCE-REPORT.md](./RESOURCE-REPORT.md) | Idle RSS/CPU and bounded-retention evidence |

## History and external ecosystem

| Document | Purpose |
| --- | --- |
| [UPSTREAM.md](./UPSTREAM.md) | Historical project origin and Rust-era baseline; not current usage guidance |
| [radar/README.md](./radar/README.md) | Monthly ecosystem drift reports (leads, not evidence) |

## History

Retired design and port material (the Rust implementation, the cutover record, the
migration baseline, the Ink feasibility spike and the port-era optimization specs)
was removed from this tree. It remains available in Git history, with the
Rust-era origin record retained separately in [UPSTREAM.md](./UPSTREAM.md):

```sh
git log --diff-filter=D --name-only -- docs/MIGRATION.md docs/architecture_en.md
git show <commit>:docs/CUTOVER-RECORD.md
```
