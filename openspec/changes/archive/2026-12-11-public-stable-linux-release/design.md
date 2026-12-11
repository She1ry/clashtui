# Design

## Context

See [proposal.md](./proposal.md) for motivation. The current preflight rejects OS IDs outside Ubuntu/Debian and requires active systemd; the setup wizard selects systemd directly. Service rendering already supports OpenRC, and the daemon already has a foreground entry point, but there is no portable supervisor path for an environment whose PID 1 is a shell. V2 state is strict and carries the last applied profile/schedule projection; transactions already protect candidate generation and publication. The current bootstrap requires Linux, `amd64`/`arm64`, Node.js 22+, npm, and systemd.

## Goals / Non-Goals

**Goals:**

- Make the install entry distro-neutral and choose service behavior from detected capabilities.
- Give normal profile and instance preferences one private, versioned user-owned YAML source.
- Preserve working profile data and runtime state through the YAML transition.
- Make the first stable public release reproducible from a reviewed snapshot in a new public repository, preserving MIT licensing and attribution.

**Non-Goals:**

- Install OS packages, add third-party repositories, or modify the environment's outer startup configuration without an explicit user action.
- Add a container image, Compose file, host port mapping, or an editor for arbitrary Mihomo keys.
- Promise native service registration for every init system. Unknown managers use the foreground launcher contract.

## Decisions

### Linux installation detects capabilities, not distribution names

Keep the verified tarball and user-prefix bootstrap. Remove the `ID`/`ID_LIKE` allowlist; check Linux, the release architecture, Node.js 22+, and npm. Detect active systemd and OpenRC independently. Use the matching native units when found. If neither is active, or a different service manager is present, provide a foreground `clashtui service run --instance=<DIR>` command and a short instruction for wiring that command into the environment's existing startup entry. The installer does not edit that outer entry. Repeated invocation for one instance must detect the existing owner.

This follows the common shape of one Linux install command with environment-specific checks. Tailscale documents a single install script for several mainstream package-manager families while listing the platforms it validates. Mihomo's own service example remains systemd-specific; that describes one service setup, not a reason to keep a distro-name allowlist. References: [Tailscale Linux install](https://tailscale.com/docs/install/linux), [Mihomo service guide](https://wiki.metacubex.one/en/startup/service/).

`Node.js >=22` and npm remain explicit prerequisites for this release. If missing, preflight stops before writes and reports an install hint for a detected package family when possible. The bootstrap does not silently use `sudo`, install packages, or add repositories.

### Native service managers and shell-PID1 environments share one lifecycle

Keep independent manager and core units for systemd/OpenRC. For no-init and unrecognized managers, add a foreground launcher that owns the manager/core child processes, writes ownership information under the private instance runtime directory, rejects a duplicate owner, and handles `SIGTERM`. TUI/CLI exit does not signal this launcher. An environment restart starts the processes again only when the environment's configured startup entry calls the displayed command; the product cannot change an outer container entry from inside.

New instance records use schema v3 and persist the selected lifecycle as
`systemd`, `openrc`, or `external`. The parser continues to accept existing
schema-v2 records with their original systemd/OpenRC values. The v3 `external`
value prevents setup, CLI and daemon service controls from guessing a native
backend on shell-PID1 hosts.

The no-init setup plan must show the exact command, instance path, run user, data directory, and the one environment setting the operator needs to make. This is a direct install into the current Linux environment; users do not enter a second container or install an image.

### Use a dedicated YAML filename beside convention-named scripts

Use `${XDG_CONFIG_HOME:-$HOME/.config}/clashtui/clashtui.yaml` and place `<profile-id>.js` files beside it. The distinct `clashtui.yaml` name avoids treating the retired `~/.config/clashtui/config.yaml` as the new schema or overwriting it. Store profile IDs in YAML, never derive them from display names or subscription URLs. Keep the first schema limited to subscription source/name, refresh policy, the existing routine settings needed for ports and TUN, and selected UI preferences. Reject unknown keys. Keep sample URLs and tokens synthetic.

The YAML is the desired, user-editable configuration. `state/current.json` remains the strict record of the last committed/applicable instance state and runtime projection; do not add policy fields to it without a schema migration. Add a strict, private reconciliation sidecar under the instance root to record the YAML content digest, last successfully reconciled digest, and an outstanding parse/validation error. These two records have distinct roles: YAML says what the user wants; state and generation records say what is currently committed and running.

The daemon reads YAML on startup, watches its parent directory so atomic file replacement is observed, debounces bursts, and re-reads the full file. TUI/CLI writes go through the daemon with the expected prior digest and use private temp-file, fsync, and rename semantics. A digest already being reconciled is coalesced. If a watch event is missed, startup reconciliation catches up; a low-frequency digest check covers filesystems that do not deliver reliable watch events.

For a valid change, update source/schedule/settings through the existing operation and publish transaction. A changed active script or active profile settings produces a candidate and Mihomo precheck before publication; only successful candidates are applied. Invalid YAML, invalid script output, or failed core validation records an error and leaves the prior generation and runtime untouched. TUI displays desired values separately from applied/pending/error status.

An exact `<profile-id>.js` file is an explicit local script source and auto-enables for that profile. Its file content is imported or fingerprinted as a managed revision before generation; modifications to the active file use the same candidate transaction. It runs as trusted local code with the instance user's permissions, without a sandbox or service-registration privileges. Removing the file means “no conventional script”; the active candidate is regenerated without it.

### Migrate existing v2 data only when the new YAML is absent

On first startup after upgrade, if the YAML does not exist, export the existing managed profile identities, names, source descriptors, schedule policy, personal settings, and active-profile selection. Resolve source URLs from the existing per-profile source files. Copy only scripts that are currently enabled into their stable-ID sibling files; preserve disabled assets in the instance. Write the YAML privately through a temporary file and atomic rename, then record migration completion in the reconciliation sidecar. Do not read the retired legacy `config.yaml`, delete state, or reset the current generation.

If YAML already exists, validate it and reconcile by stable profile ID. A conflict that could remove or replace existing profile data is reported with both locations; it is not resolved by silently overwriting either copy. Recovery continues to use the existing publish journal and last-known-good generation.

### Keep network setup scoped and observable

Port probes run in the current environment/network namespace and report the actual occupied listener. Setup can propose a free alternative but never kills the owner. TUN starts disabled. Enabling it checks `/dev/net/tun` and the needed network-administration capability in the current environment; a container runtime must supply those capabilities. Failed checks preserve the current YAML-applied and running configuration. Applying TUN or another restart-required field reports that core restart is needed and uses the existing reviewed apply path.

### Publish from a clean public repository

Use the new public repository `She1ry/clashtui` for the first stable release. Build its initial `main` from the reviewed working-tree snapshot as a new root commit. Do not copy `.git`, old branches, tags, or commit ancestry from the private `She1ry/mihomo-tui` repository. Preserve the MIT license and required source attribution. Before pushing the snapshot, inspect every included file for credentials, real subscription URLs, personal paths, logs, and other private data; a clean Git history does not make unsafe file contents safe. Keep the old repository private.

Keep versioned release asset names, checksum sidecars, and the `v*` tag trigger in the new repository for maintainers who need a fixed version. For the normal user path, a bootstrap invoked without `--tag` downloads `clashtui-node.tgz` and its sidecar from GitHub's `/releases/latest/download/` URL. Stable releases publish those unversioned aliases beside the versioned assets; prereleases do not create or change them. This gives readers one copyable command and makes GitHub's latest stable release the default. The bootstrap uses `/dev/tty` for its install confirmation and first-run TUI when invoked as `curl | sh`, so the pipe does not swallow interactive input.

Set package metadata, changelog entry, bootstrap `PINNED_TAG`, repository URLs, and release body for `1.0.0`/`v1.0.0`; derive stable/prerelease labels from the tag and remove hard-coded preview wording. The root README and getting-started pages lead with the one-command latest-stable path, explain Node/npm requirements and what first-run setup will do, then link to detailed service and troubleshooting instructions. Keep pushing `main` separate from publishing. Before the stable tag is created, verify that `She1ry/clashtui` is public and its versioned and latest-stable alias assets are anonymously downloadable.

The user guide documents the same install entry across Linux, then explains service-manager behavior by detected capability. The clean-install gate covers systemd, OpenRC/musl, and a no-init shell-PID1 environment, plus `amd64` and `arm64` package/core artifacts. On musl, the lock adapter must work with Alpine's BusyBox `flock` without adding `util-linux`; the Node parent enforces lock timeouts so GNU-only `flock` options are unnecessary. Run Alpine acceptance as an unprivileged user so permission checks match normal installs. This is a tested integration matrix, not a release-time distro-name allowlist; unlisted distributions remain able to proceed when the required Linux, Node, architecture, and launcher capabilities are present.

## Risks / Trade-offs

- **A missing service manager has no universal boot API** → provide a stable foreground command and exact integration instructions; report that restart autostart depends on the environment calling it.
- **A broad Linux claim can exceed tested combinations** → gate stable publication on the service-mode/architecture matrix, distinguish tested from best-effort combinations in docs, and never reject a distro only by its name.
- **A clean repository can still contain private source material** → review the exact snapshot before the first push; scan files for credentials, real subscription URLs, personal paths, logs, and private artifacts. Excluding old history alone is not a content audit.
- **YAML contains subscription credentials and scripts execute code** → owner-only files/directories, redacted logs/results, strict script resource limits, and clear trusted-code documentation.
- **External edits can race with a TUI save or arrive through a bind mount** → compare digests, watch the parent directory, use a low-frequency recheck, and refuse stale writes.
- **The environment may lack TUN device or capability** → keep TUN off, validate before apply, and leave the last working configuration in place.
- **A failed migration could strand an existing profile** → create YAML only when absent, use an atomic export, keep the v2 state and generation intact, and make the export idempotent.

## Migration Plan

1. Add the YAML schema, permission checks, reconciliation sidecar, and idempotent v2 export before switching readers/writers.
2. Add capability-based preflight, systemd/OpenRC selection, and the foreground launcher; verify process ownership and signal behavior in isolated environments.
3. Add TUI/CLI synchronization and active-script candidate application; verify bad YAML/scripts leave the old runtime active.
4. Update bilingual user/developer/release docs and the release workflow. Prepare a reviewed source snapshot, scan it for private data, then push it as a clean initial commit to `She1ry/clashtui`. Keep `She1ry/mihomo-tui` private. Run the clean-install matrix and verify anonymous asset access on the new repository.
5. Set package/changelog/bootstrap/repository metadata to `1.0.0`/`v1.0.0`; create the release tag only after the user explicitly requests publication and the acceptance gate passes. Package rollback keeps instance data; if rolling back across a YAML schema change, back up and restore the private YAML together with the instance snapshot.

## Open Questions

None. The distro-neutral install policy, service-less startup condition, YAML path, script filename convention, and first stable version have been confirmed.
