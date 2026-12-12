# Design

## Context

See [proposal.md](./proposal.md) for the installation failures. `SetupService.apply` currently creates private directories and state but no runtime config; setup then installs the core, while both native units and `service run` launch Mihomo with `-f runtime/current`. Mihomo creates that missing path as a regular file. `production.ts` later treats it as a symlink and reads the controller secret from its target. The no-init plan also marks both external roles complete even though setup deliberately starts neither process.

## Goals / Non-Goals

**Goals:**

- Make a fresh instance ready for its first service start, even before a profile exists.
- Detect and explain an invalid runtime pointer without destroying the file at that path.
- Ensure core install, update, and rollback publish a version directory usable by the launcher.
- Give operators copyable, accurate instructions for starting and keeping external services alive.

**Non-Goals:**

- Install or configure a host service manager, edit the container/VM startup entry, or modify shell profiles automatically.
- Daemonize the external launcher or make it survive a machine reboot without an environment startup entry.
- Import or alter subscription data while initializing the empty runtime.

## Decisions

1. **Create a private bootstrap config as part of confirmed setup.** When `runtime/current` is absent and state has no active generation, setup writes `runtime/bootstrap.yaml` with the chosen mixed port, loopback controller endpoint, and a 32-byte random hex secret, then creates `runtime/current -> bootstrap.yaml`. Both are private. A valid existing pointer is reused. If a regular file occupies the reserved path and no generation is active, the plan names a free backup path; after confirmation, setup copies its original bytes there before replacing the reserved path with the bootstrap link. Dangling links, outside targets, and invalid pointers while a generation is active block setup.
2. **Represent initialization as a visible setup step.** The plan reports whether the runtime pointer is ready, pending, or blocked. Applying setup initializes it before installing or starting the core. This lets an interrupted setup resume and avoids relying on Mihomo's implicit default-file creation.
3. **Fail early on invalid pointers.** The external launcher checks the pointer before spawning children. The diagnostic names the invalid shape and safe recovery steps; it does not mutate user files. The manager's secret reader also handles a non-link explicitly rather than leaking `EINVAL`.
4. **Keep `bin/current` as a directory link.** Core install and rollback atomically point it to `bin/versions/<version>`, matching every service's `<current>/mihomo` executable path.
5. **Make no-init lifecycle states visible.** External plan steps use a manual/configured status, not a false service-start success. Completion output says the launcher has not started, prints the executable and instance paths for the foreground command and a separate TUI command, and distinguishes a detached terminal session from reboot startup. The default remains foreground so the outer environment can supervise it.
6. **Explain PATH without mutating profiles.** If the installed bin directory is missing from PATH, print a one-shell export and a separate instruction for adding it to the user's chosen shell profile. Use the absolute executable path in setup's copyable commands where available.

## Risks / Trade-offs

- [A generated controller secret must remain private] → Write it only to a mode-0600 bootstrap config, never to plan output, logs, state, or `instance.json`; later generations inherit it through the existing active-config reader.
- [A regular file at `runtime/current` may contain user edits] → Show the exact backup path in the confirmation plan, preserve the original bytes before creating the reserved link, and refuse this repair when a profile generation is active.
- [A foreground command can look like a stalled installer] → Explicitly say it is the long-running service process and instruct users to open a second terminal for the TUI.
- [No-init startup behavior differs by container/VM host] → Document the generic `service run` command and state that only the outer environment can arrange boot startup; do not guess or edit an unknown startup file.

## Migration Plan

New instances receive the bootstrap config during setup. Existing valid `runtime/current` links and active generations remain untouched. A regular file with no active generation is copied to a plan-listed backup before setup creates the bootstrap link; unsafe links and invalid pointers with an active generation remain blocked. The existing schema-v3 instance record remains unchanged. Rollback is the previous package; the bootstrap file and symlink remain valid for that package because they use the existing Mihomo config format.

## Open Questions

None.
