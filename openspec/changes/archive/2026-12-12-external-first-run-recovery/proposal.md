# Proposal

## Why

Fresh instances on hosts without systemd/OpenRC currently start Mihomo against an absent `runtime/current`, allowing Mihomo to create a regular file where the manager expects a symlink. The manager then exits during startup, and a manual recovery config without a controller secret cannot reconcile the user's saved subscription settings. The completion screen also leaves the operator unsure which process to start, which terminal to use, and what survives SSH disconnects or reboots.

## What Changes

- Initialize a private bootstrap Mihomo config with the configured loopback controller, mixed port, and a generated controller secret before starting services.
- Make setup and the foreground launcher report an actionable error for an invalid `runtime/current` instead of leaking `EINVAL`.
- Keep `bin/current` pointing at the installed version directory so service commands can resolve `bin/current/mihomo` after install, update, and rollback.
- Clarify setup output for hosts without a native service manager: setup does not start or register a service; show exact commands for the long-running launcher and a separate TUI session, and explain session detachment versus reboot startup.
- Make the installer's PATH guidance distinguish the current shell from future login shells without editing shell profiles automatically.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `managed-mihomo-installation`: initialize a usable private runtime before the core starts and clarify external launcher ownership and recovery.
- `guided-installation`: show complete, copyable post-setup commands and accurately report whether services are running or only prepared.

## Impact

- Setup/runtime initialization, foreground launcher validation, core maintenance symlink publication, and first-run wizard output in `packages/clashtui/src/`.
- Setup, service, daemon assembly, and install-script tests in `packages/clashtui/test/`.
- Linux installation documentation and the two listed OpenSpec capability deltas.
- No new runtime dependencies; generated controller secrets remain private and are not printed or stored in `instance.json`.
