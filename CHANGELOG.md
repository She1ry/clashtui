# Changelog

All notable changes in the public repository are recorded here. This changelog
starts with the first stable release; older preview history remains in the
private development repository and is not part of this public snapshot.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and releases follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.4] - 2026-12-12

### Fixed

- No-init setup now starts the manager and Mihomo in a detached launcher after
  confirmation, then opens the TUI. Later interactive `clashtui` runs start or
  reuse the same launcher and wait for both services to become ready.
- Startup failures now point to a private per-instance log. Recovery verifies
  the authenticated manager and exact instance before replacing an orphan, and
  leaves any live managed core or ambiguous process untouched.
- Concurrent interactive starts now wait briefly for the winning launcher to
  acquire instance ownership before reporting startup failure. This closes a
  startup race observed on slower ARM64 CI runners.

## [1.0.2] - 2026-12-12

### Fixed

- First-run setup now creates and validates the managed runtime configuration
  before starting Mihomo, and repairs the runtime link after an interrupted
  setup while preserving the prior file as a backup.
- Managed core activation now points `bin/current` at the selected version
  directory, so the supervisor can find and start the Mihomo executable.
- Setup progress, release lookup failures, shell PATH guidance, and manager
  startup instructions now make external-service and foreground-only hosts
  easier to recover and operate.

## [1.0.1] - 2026-12-12

### Added

- First-run core setup can use an HTTPS GitHub mirror for release metadata and
  core assets through `CLASHTUI_GITHUB_MIRROR_BASE`.

## [1.0.0] - 2026-12-11

First stable Linux release of ClashTui.

### Added

- Distro-neutral setup for Linux `amd64` and `arm64`, with Node.js 22+ and npm.
- Native systemd/OpenRC service integration and a foreground supervisor for
  environments that use an existing startup entry.
- Private, versioned user YAML for profile sources, refresh schedules, supported
  settings, explicit selections, ports, TUN, and UI language.
- Fresh setup does not import retired direct-write config or database files;
  they remain untouched. Existing managed-v2 settings export only when the new
  YAML is absent.
- Per-profile conventional scripts beside the user YAML, with candidate
  generation, Mihomo validation, and last-known-good runtime preservation.
- A Linux bootstrap that follows the latest stable release by default, supports
  optional tag pinning, and verifies the package against its SHA-256 sidecar.

### Changed

- The public source starts in `She1ry/clashtui` from a reviewed snapshot with a
  new Git root commit. The old `She1ry/mihomo-tui` repository remains private.
- TUN remains disabled by default. Enabling it requires `/dev/net/tun` and
  `CAP_NET_ADMIN` in the current environment.
- Release notes and install guidance distinguish stable and prerelease tags and
  require anonymous asset verification before stable publication.

### Security

- The public snapshot is reviewed for credentials, real subscription URLs,
  personal paths, logs, and other private material before its first push.
- User YAML and sibling scripts remain owner-only files; scripts are trusted
  local code and are not sandboxed.
