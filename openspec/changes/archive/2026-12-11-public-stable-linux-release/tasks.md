# Tasks

## 1. Private YAML and migration

- [x] 1.1 Define and implement the versioned YAML schema, whitelist, default file creation, ownership/mode checks, redaction, and atomic writer; verify valid/invalid documents, unknown keys, secret handling, and `0600` permissions in isolated filesystem tests.
- [x] 1.2 Implement idempotent export from an existing v2 instance into `clashtui.yaml`, preserving stable profile IDs, subscription sources, schedule policy, personal settings, active selection, and enabled script contents; verify repeat startup changes nothing and never overwrites the retired `config.yaml` or deletes source data.
- [x] 1.3 Add the reconciliation sidecar and digest-based startup/external-file reconciliation; verify valid edits apply, invalid YAML preserves the prior runtime, and concurrent stale TUI writes cannot overwrite an external edit.
- [x] 1.4 Route CLI/TUI configuration writes through the daemon and YAML transaction; add an assembly-level test proving production wiring reads and writes the same file, then update the storage/config guide and verify every documented path and example matches the schema.

## 2. Script convention and schedule synchronization

- [x] 2.1 Discover `<profile-id>.js` beside the YAML and automatically bind it to that stable ID; verify each profile remains isolated, display-name changes do not change the binding, and profiles without a file retain their managed assets.
- [x] 2.2 Watch active script changes and removal, then generate, precheck, and apply candidates through the existing transaction; verify success applies, invalid output preserves the active generation, restart-required changes report their state, and no service privilege is given to scripts. Update the trusted-script guide.
- [x] 2.3 Synchronize schedule enabled/interval fields between YAML, CLI/TUI, and scheduler runtime; verify external interval edits update future scheduling without downloading immediately and invalid intervals preserve the previous plan. Update the subscription guide.

## 3. Linux capability detection and resident services

- [x] 3.1 Replace the Ubuntu/Debian and systemd-only preflight with Linux, architecture, Node/npm, and service-capability probes; verify an unlisted distro ID is not rejected by name, systemd/OpenRC are detected correctly, and missing runtime/architecture fails before writes.
- [x] 3.2 Implement the foreground no-init launcher with instance ownership, manager/core supervision, duplicate-start refusal, and `SIGTERM` handling; verify a shell-PID1 fixture keeps the services alive after TUI exit, restarts through its configured entry, and does not touch another instance.
- [x] 3.3 Wire setup and service commands to systemd, OpenRC, or the generic launcher; verify setup prints the exact no-init startup command and does not edit the outer entry. Update the Linux service and container-start instructions.
- [x] 3.4 Add current-environment port and TUN preflight, default TUN off, and safe apply errors; verify an occupied port is never killed, missing `/dev/net/tun`/network capability preserves the old runtime, and no host-wide or published-port changes are attempted. Update TUN and troubleshooting docs.

## 4. Public documentation and release workflow

- [x] 4.1 Update the bootstrap to remove the distro-ID/systemd hard gate while retaining checksum, runtime, architecture, and writable-prefix checks; verify local dry-run and isolated shell fixtures cover systemd, OpenRC, and no-init cases without downloading or changing the host.
- [x] 4.2 Refresh English and Chinese README, getting-started, installation, configuration, service, TUN, backup, troubleshooting, development, and release guidance; verify internal links, commands, supported capability matrix, and sanitized sample URLs/scripts.
- [x] 4.3 Align package metadata, lockfile, changelog, bootstrap `PINNED_TAG`, and release workflow for `1.0.0`/`v1.0.0`; verify mismatched version inputs fail before upload, stable tags produce non-prerelease notes, and prerelease tags remain marked prerelease.
- [x] 4.4 Expand CI/clean-install acceptance across `amd64`/`arm64`, glibc/systemd, musl/OpenRC, and no-init startup; keep Alpine's BusyBox `flock` without `util-linux`, run permission-sensitive tests unprivileged, and verify package checksums, installed CLI/daemon, core asset identity, service survival, TUI/YAML synchronization, and no fixture or golden-baseline changes. All seven jobs passed in hosted CI run [#48790529657](https://github.com/She1ry/clashtui/actions/runs/48790529657).
- [x] 4.5 Make the default install follow the latest stable release with one copyable command; publish stable-only unversioned bootstrap/package aliases with valid SHA-256 sidecars, retain fixed-tag assets for advanced use, make `curl | sh` preserve terminal interaction, and simplify bilingual landing/getting-started instructions around prerequisites, first-run setup, and adding a Mihomo profile.

## 5. Integrated acceptance

- [x] 5.1 Run the project's typecheck and test suite, plus clean-prefix package acceptance, in an isolated checkout; verify all documented acceptance results are recorded without contacting a live Mihomo instance or modifying the host proxy.
- [x] 5.2 Complete clean-install and restart acceptance on the supported service-mode/architecture matrix; verify the same package/entry works without an Ubuntu-only gate and document any combinations that remain best-effort rather than claiming untested success. CI covers systemd/OpenRC selection and the no-init supervisor on `amd64`/`arm64` and musl; native OpenRC runtime remains explicitly unverified/best-effort in `docs/SERVICE-ACCEPTANCE.md`.
- [x] 5.3 Prepare the Mihomo-only `She1ry/clashtui` snapshot without `.git`, prior branches, tags, or commit history; omit local `.agents/` skills and retired sing-box templates while retaining sing-box refusal tests; scan every included file for credentials, real subscription URLs, personal paths, logs, and private material; preserve MIT license and attribution; push only the reviewed snapshot as root commit `7daa459`, and confirm `She1ry/mihomo-tui` remains private.
- [x] 5.4 Before the first public stable tag, verify `She1ry/clashtui` and its versioned and latest-stable alias assets are anonymously accessible; verify package/changelog/bootstrap are all `1.0.0`/`v1.0.0`, latest aliases and their sidecars download anonymously, release notes contain no preview wording, and no existing tag is moved. Release workflow [#48804581459](https://github.com/She1ry/clashtui/actions/runs/48804581459) succeeded; the anonymous repository and Release pages returned HTTP 200, all eight assets were listed and downloaded without credentials, all four SHA-256 sidecars passed, stable aliases matched the versioned files byte-for-byte, the Release was not a prerelease, and its notes contain no preview wording.

## Workflow follow-up

- Archive this change only after implementation and acceptance are complete, then run `openspec validate --specs`.
- Create or push the `v1.0.0` release tag only as part of an explicit release request; a `main` push alone is not publication.
