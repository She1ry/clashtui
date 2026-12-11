# Proposal

## Why

The project already builds a verified Linux release tarball, but a new machine still needs manual package installation, core setup, service creation, and several separate commands. A guided first-run flow can make a fresh Ubuntu/Debian installation predictable while keeping system changes reviewable and recoverable.

## What Changes

- Add a release bootstrap path and interactive first-run wizard that detect Node.js, architecture, systemd, and existing proxy state before making changes. After setup, invoking `clashtui` opens the managed v2 interface by default.
- Support automated setup on Ubuntu/Debian with systemd on amd64 and arm64; require Node.js 22+ and npm. Install the app as the current user, then request sudo only for listed system-service actions.
- Reuse the existing trusted Mihomo release verification and service operations. Show a plan and get confirmation before creating an instance, installing Mihomo, or registering services. Never enable TUN/system proxy, stop unrelated services, kill port owners, or delete existing data implicitly.
- **BREAKING:** retire the legacy direct-write CLI/TUI, old config/database read path, sing-box compatibility records, and old-format migration commands. The release uses the managed v2 CLI/TUI/daemon path only. Existing files remain untouched and are not imported or deleted.
- Keep the script-override/extension feature and its active `extensions.toml` support. Remove only dependencies and compatibility code proven unnecessary after the legacy path is retired; `smol-toml` remains unless the active extension format changes in a separate decision.
- Replace the current user-facing docs with concise Chinese and English install, setup, upgrade, recovery, and release instructions. Remove stale Rust/cutover/migration guidance from the current docs tree; Git history remains available.
- Keep the existing GitHub Release tarball and SHA-256 flow, and attach the verified bootstrap installer. Package updates remain user-triggered and separate from Mihomo core updates.

## Capabilities

### New Capabilities

- `guided-installation`: verified release bootstrap and guided setup of a fresh Linux managed instance.

### Modified Capabilities

- `managed-mihomo-installation`: add guided fresh setup and retire old-instance migration paths while retaining privilege, recovery, and data-ownership safeguards.
- `mihomo-only-maintenance`: remove legacy database/config import requirements while preserving active Mihomo and extension behavior.
- `management-interface`: make the managed v2 CLI/TUI the only release entry path and remove the legacy direct-write interface.

## Impact

- Affects the release bootstrap artifact, `.github/workflows/release.yml`, the default CLI/TUI routing, setup/core/service paths, Linux install docs, and the legacy CLI/TUI, state reader, importer, and `migrate` command removal.
- `smol-toml` remains required by the active script-override and extension settings reader; it is not a dead dependency.
- Does not change supported manual Linux runtime behavior outside the guided Ubuntu/Debian systemd setup target. OpenRC remains a documented manual path.
- The next preview is expected to use package version `0.3.2` with tag `v0.3.2-alpha.3` after the release audit; publishing or creating the tag is outside this plan.
- The separate `ecosystem-radar` worktree change is not part of this capability. It is not release-ready until the review findings are resolved.
