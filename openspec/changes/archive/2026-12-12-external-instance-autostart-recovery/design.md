# Design

## Context

See proposal.md for the user-visible failure. The external backend already has a foreground supervisor, an instance-wide launcher lock, a daemon singleton lock, and a private owner record. A manager can outlive its launcher, leaving the daemon lock held while Mihomo is stopped. The current external `daemon stop` path intentionally refuses to stop only the manager, so neither TUI startup nor `service run` can recover that state.

## Goals / Non-Goals

**Goals:**

- Make a confirmed external setup and the normal interactive `clashtui` command leave the user with a working manager/core pair and TUI.
- Keep status/help/doctor read-only.
- Recover only an orphan manager whose identity is proven from the authenticated control socket and `/proc`; preserve the fail-closed rule for an active launcher, an unverified manager, or an already-running core.
- Keep the launcher alive after TUI exit and SSH disconnect, while leaving reboot startup registration explicit.

**Non-Goals:**

- Registering shell, container, systemd, or OpenRC startup entries without user action.
- Adopting or stopping a core process whose ownership cannot be verified.
- Changing service behavior for native systemd/OpenRC instances.

## Decisions

### Start external services only on an explicit interactive path

After the setup plan is confirmed, setup launches the external supervisor detached, waits until both children are reported ready, and then opens the TUI. Opening an already configured external instance through the normal interactive command performs the same ensure-running check. Help, version, status, and doctor paths remain local/read-only. A small readiness timeout gives a bounded failure with the private log path and the foreground `service run` recovery command.

Alternative considered: keep setup manual and require a second service command. This is the current behavior that left a successful installation with a stopped core, so it is rejected.

### Recover an orphan manager only from verified ownership evidence

`service run` first acquires the foreground launcher lock. If the daemon singleton lock is held, it reads the manager PID through the authenticated control socket and confirms the process command line names this package's daemon entry and the exact instance path. It also checks that no process is already running this instance's managed Mihomo binary. Only then may it send SIGTERM to the manager and wait for the singleton lock to release. Any missing, mismatched, or ambiguous evidence fails closed with the PID and manual recovery guidance; lock files are never deleted to force progress.

Alternative considered: kill the PID stored in an owner file or remove `daemon.lock`. Both can stop an unrelated or live manager and violate the singleton lock contract, so neither is used.

### Keep one supervisor across clients

The automatic path starts the same `service run` command as a detached process with output appended to a mode-0600 log under the instance run directory. The supervisor's existing launcher lock remains the single owner of the manager and core. TUI exit does not stop it. The setup result reports the actual readiness state, and the printed startup-entry command remains the reboot mechanism.

Alternative considered: have the TUI spawn Mihomo directly. This would split process ownership, bypass the existing supervisor, and make restarts and shutdown signals ambiguous.

## Risks / Trade-offs

- **[Background startup fails after setup writes are committed]** → Report the exact failing phase and private launcher log path; retain the verified instance and allow an explicit retry.
- **[A manually launched manager uses the same instance]** → Require authenticated PID and exact command-line verification; stop only when no foreground launcher or managed core is active.
- **[The detached launcher is lost on host reboot]** → Preserve the explicit startup-entry instruction and state that session backgrounding does not configure reboot recovery.
- **[A daemon is slow to start]** → Use a bounded readiness wait and never report success before both manager and core are confirmed.

## Migration Plan

No instance schema change is needed. Existing external instances gain automatic startup on interactive use. A verified orphan manager is gracefully stopped and re-created under the external supervisor; unknown processes and active cores are left untouched. Rollback is the normal package downgrade and manual use of the previously documented foreground launcher.
