# Proposal

## Why

The maintained code is in a private repository with a long, mixed history. A public stable release must not expose that history or accidental private material. The release will use a new public repository, `She1ry/clashtui`, initialized from a reviewed source snapshot with a clean Git history; the existing `She1ry/mihomo-tui` repository remains private. The Linux installer must also work from capabilities rather than rejecting distributions by name. A stable release needs one private, editable configuration source that stays in sync with the TUI and applies safely when subscriptions, intervals, ports, TUN, or scripts change.

## What Changes

- Replace the Ubuntu/Debian allowlist with a capability-based Linux install flow. Keep one verified Linux package and bootstrap, detect architecture, Node.js, service manager, port conflicts, and TUN access, and do not reject a distribution solely because of its `/etc/os-release` ID.
- Keep native systemd and OpenRC service integration. For environments without a supported service manager, provide a managed run command that can be placed in the environment's existing startup entry; it keeps ClashTui and Mihomo running after the TUI exits and starts them again when that entry runs after a restart. This does not add a nested container or Compose workflow.
- Keep TUN off by default. When enabled, validate that the current environment has the required TUN device and network capability; explain missing permissions without changing the host network or killing processes. Detect occupied ports and let the user choose a free port.
- Add a private user YAML file at `${XDG_CONFIG_HOME:-$HOME/.config}/clashtui/clashtui.yaml`. It is the source for supported subscription, per-profile refresh, port/TUN, and routine UI settings. Load it at startup, watch external edits, and write TUI changes back atomically. Reject unknown keys and preserve the last known-good runtime on invalid input.
- Keep one script per profile beside the YAML, named `<profile-id>.js`. The file's presence enables that profile's script automatically. A change to the active profile's script generates, validates, and applies a candidate immediately; failures leave the last known-good runtime in place. Document that scripts are trusted local code.
- Preserve existing managed-instance data during upgrade. If the new YAML is absent, export the existing managed profile settings into it without overwriting the retired legacy `config.yaml` or deleting user files. Store runtime status and reconciliation metadata separately from the user-owned YAML.
- Prepare `She1ry/clashtui` for the public stable `v1.0.0` from a reviewed source snapshot and a new initial commit. Do not copy the existing repository's `.git` data, branches, tags, or commit history. Preserve the MIT license and required attribution; scan snapshot contents for credentials, real subscription URLs, personal paths, logs, and other private data before pushing. Complete bilingual guides, align package metadata/changelog/bootstrap/workflow, and gate the stable tag on privacy and Linux acceptance.

Out of scope: Windows/macOS, a new Docker image or Compose setup, arbitrary editing of the full Mihomo configuration, and changes to the host's networking outside the environment where ClashTui runs.

## Capabilities

### New Capabilities

- `user-configuration`: private YAML as the editable source for routine settings, with startup loading, external-change reconciliation, TUI synchronization, and sibling per-profile scripts.
- `release-publication`: stable and prerelease tag validation, version alignment, checksum assets, and accurate public release metadata.

### Modified Capabilities

- `guided-installation`: Linux-wide capability detection and setup across service-manager and no-init environments.
- `managed-mihomo-installation`: resident manager/core operation, portable startup integration, and safe port/TUN setup.
- `daemon-control`: a run lifecycle that survives TUI exit and can be relaunched by the environment startup entry.
- `profile-overrides`: automatic per-profile script discovery and immediate validated application for active-profile edits.
- `subscription-scheduling`: YAML-backed refresh intervals synchronized with TUI edits while retaining scheduler runtime status.

## Impact

Affected areas include `packages/clashtui/src/setup`, `service`, `daemon`, `config`, profile/schedule applications and TUI workflows; the Linux bootstrap and release workflow; bilingual install, storage, profile, and release documentation; a reviewed clean-history snapshot for `She1ry/clashtui`; and clean-install acceptance across Linux service modes and `amd64`/`arm64`. Existing `state/current.json` remains a strict runtime record; user policy belongs in the YAML and a versioned sidecar rather than an unversioned state field.
