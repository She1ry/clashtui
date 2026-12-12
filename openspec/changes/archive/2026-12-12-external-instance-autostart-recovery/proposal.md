# Proposal

## Why

On Linux hosts without systemd or OpenRC, setup currently reports a managed instance as ready while leaving both services stopped. A previously started manager can then keep the daemon lock after Mihomo stops; the normal TUI opens against that manager, while `service run` refuses to launch a duplicate and external mode has no supported recovery path. The result is an installed but unusable instance that requires manual process investigation.

## What Changes

- Start the external manager/core launcher after a user confirms first-run setup, and report success only after both processes are ready.
- Make the interactive `clashtui` entry ensure that an external instance's manager and Mihomo are running before opening the TUI; recover a same-instance orphan manager only after verifying that no foreground launcher owns it and that no unmanaged core would be duplicated.
- Preserve `service run` as the foreground command for environment startup entries and keep read-only commands from starting services.
- Keep startup-entry and shell-profile changes explicit; external services may run for the current host session without being registered for reboot.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `guided-installation`: successful external setup starts the services and opens a usable TUI.
- `managed-mihomo-installation`: external launcher startup safely recovers an orphan manager and supervises both processes.
- `daemon-control`: only the interactive TUI startup path may ensure external services; status/help/doctor remain read-only.

## Impact

- Affected code: setup wizard/coordinator, CLI startup, foreground launcher, daemon process ownership, and related tests.
- Affected documentation: first-run setup, no-init operation, service lifecycle, and recovery guidance.
- No new dependencies or changes to native systemd/OpenRC service ownership.
