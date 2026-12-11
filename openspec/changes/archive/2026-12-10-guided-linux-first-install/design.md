# Design

## Context

See `proposal.md` and the four delta specs. The repository already has a schema-v2 `SetupService`, verified Mihomo core maintenance, independent systemd/OpenRC services, and a GitHub Release workflow that emits a tarball plus SHA-256. Today `clashtui` without a managed instance falls into the legacy direct-config CLI/TUI, while v2 requires an explicit instance path. The release artifact is a Node package and requires Node.js 22+ and npm.

## Goals / Non-Goals

**Goals:**

- Make the managed v2 instance the only runtime shipped by the next preview.
- Let a new Ubuntu/Debian system install the app and finish a reviewed Mihomo setup through one guided entry path.
- Remove obsolete runtime paths without removing the active script-override/extension feature.

**Non-Goals:**

- Import old `clashtui.db`, old config trees, or existing unmanaged Mihomo services.
- Install Node.js, set up apt repositories, publish to npm, enable TUN, or change system proxy settings.
- Replace the existing package/core update mechanisms with background updates.

## Decisions

### One pinned bootstrap entry, then one setup wizard

The Release attaches a small Linux bootstrap script with the versioned tarball and checksums. The script carries the exact tag it belongs to, checks the host and Node/npm, verifies the tarball, installs into the invoking user's prefix, and launches the package's setup wizard. It does not resolve a floating `latest` URL: GitHub's default latest endpoint may select the stable release when the user explicitly wants a preview.

Alternative: ask users to download and install the tarball manually, then run several setup commands. That keeps the current package interface but misses the requested guided experience.

### Reuse v2 operations behind a local first-run coordinator

Add one local setup coordinator that composes the current new-instance plan/apply, trusted core install, and service registration operations. It must not require an already-running daemon to set up that daemon. After successful service setup it selects the canonical default instance root `${XDG_DATA_HOME:-$HOME/.local/share}/clashtui/default`, so bare `clashtui` opens the managed TUI without a separate pointer file. Multiple/custom instances continue to use the existing explicit `--instance` option.

Alternative: call the existing IPC-only setup/core/service commands sequentially from the shell. This fails on a fresh machine before the daemon exists and would create a second, fragile orchestration path.

### Detect first, review, then mutate

Preflight reads `/etc/os-release`, architecture, Node/npm versions, systemd availability, existing managed state, service names, and candidate ports. Unsupported hosts fail before writes. The wizard shows the plan and asks for confirmation once before creating user files; each system-service action then requests the exact sudo operation it needs. Conflicts are resolved by choosing a new port or exiting. Existing services are never stopped or adopted automatically.

Alternative: install services during `npm install`. That would make package installation mutate the host before the user sees the instance or service plan, so package installation stays user-scoped and the explicit setup command owns system changes.

### Default core remains stable and verified

The first-run setup selects the current stable Mihomo core by default and reuses `core/maintenance.ts` for asset identity, trusted digest, size limits, executable identity, candidate precheck, and rollback. Preview/stable selection is shown explicitly; the app preview version does not silently select an alpha core. Core upgrades remain separate user-triggered operations.

Alternative: couple the core channel to the application prerelease channel. The app and core release cadence differ, and coupling could unexpectedly install an alpha core on a preview app.

### Retire legacy runtime by capability boundary

Remove the old direct config/DB path, old TUI/CLI command handlers, sing-box record compatibility and `migrate` workflow from the shipped package. Keep the managed v2 TUI/CLI/daemon, Mihomo profile engine, and extension/script/mixin stages. Keep `smol-toml` because the retained extension settings still read `extensions.toml`; remove dependencies only after a source and package-graph audit proves they are unused. Historical migration/Rust docs are removed from the current docs tree, while Git history remains.

Alternative: keep legacy modules behind a hidden flag. That leaves a second code path and ongoing maintenance surface after the user chose a new-project clean break.

### Keep app and core lifecycles independent

The package installer may replace the app version only after its package checksum passes. It never updates, stops, or restarts Mihomo. Uninstall removes the npm package and may unregister services only after a separate confirmation; it never deletes the instance. The existing rollback tarball procedure remains the app rollback path.

## Risks / Trade-offs

- **Legacy users can no longer import old data** → show a clear fresh-instance warning, never delete source files, and state this breaking change in both READMEs and release notes.
- **A sudo prompt could affect a different service** → use exact fixed argv, show service names and user before confirmation, verify unit ownership, and refuse an ambiguous owner.
- **Host detection can misclassify derivative distributions** → use conservative `/etc/os-release` IDs and fail closed outside Ubuntu/Debian rather than guessing.
- **Preview tags can be confused with stable** → make the release tag part of the versioned installer, print it before install, and verify the matching tarball checksum.
- **Deleting legacy files could remove behavior still used by the package** → map imports and package contents first; retain tests for shared behavior and remove only modules exclusively owned by the retired path.
- **The retained `smol-toml` package looks historical** → document its live extension-settings use; do not replace it as part of this change.

## Migration Plan

1. Remove the legacy runtime and update the default entry path while preserving the active managed v2 features.
2. Build the pinned `v0.3.2-alpha.3` preview package and bootstrap asset; verify the release workflow accepts the prerelease tag and produces checksum files.
3. Validate the bootstrap and setup flow in isolated Ubuntu/Debian systemd environments with fake service operations, plus clean package-prefix installation on amd64 and arm64 CI runners where available.
4. Publish only after the user reviews the preview result. Keep the prior preview tarball for package rollback. The new version never rewrites or deletes old directories; reverting the app does not restore old code to the new package data path.

## Open Questions

None.
