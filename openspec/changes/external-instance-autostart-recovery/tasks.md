# Tasks

## 1. Recover external launcher ownership

- [x] 1.1 Make `service run` detect an orphan manager after acquiring the foreground lock, verify its PID through authenticated IPC and exact instance command-line arguments, refuse recovery when a managed core is already running or identity is ambiguous, and gracefully stop/wait only for the verified orphan; cover recovery, active-owner refusal, and fail-closed cases in `foreground-launcher.test.mjs`.
- [x] 1.2 Document the verified recovery behavior and the manual diagnostic path for ambiguous ownership; verify CLI/installation docs describe the same rules.

## 2. Start external services from normal interactive use

- [x] 2.1 Add a detached external-launcher start helper with a private per-instance log and bounded readiness check; verify it starts once, waits for manager/core, and reports startup failures with the log path.
- [x] 2.2 Wire successful first-run setup and interactive `clashtui` startup through the helper before entering the TUI; keep help/status/doctor paths read-only, and add focused CLI/wizard tests for setup completion, missing manager, stopped core, and already-running services.
- [x] 2.3 Update English and Chinese install guides for automatic current-session startup and explicit reboot startup; verify documented commands match the bootstrap and CLI.

## 3. Validate and publish the recovery release

- [x] 3.1 Prepare matching package, source, lockfile, bootstrap, and changelog versions for the next patch release; verify the release tag agreement checks locally.
- [x] 3.2 Run `npm run typecheck`, `npm test`, `npm run accept`, `openspec validate external-instance-autostart-recovery --strict`, and `openspec validate --specs`; perform the repository-required mutation checks for the new recovery and auto-start behavior.
- [ ] 3.3 Commit and push the reviewed change, publish the authorized patch tag following `docs/RELEASE.md`, and verify the GitHub Release assets and Actions workflow.
