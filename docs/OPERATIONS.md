# Runtime operations

Language: [English](./OPERATIONS.md) | [中文](./OPERATIONS_ZH.md)

ClashTui manages Mihomo on Linux through a managed instance. The terminal UI
and CLI send business operations to that instance's manager. The manager and
core have separate lifecycles under systemd/OpenRC; an external startup entry
can instead run both under the foreground supervisor.

## Service modes

| Instance backend | Lifecycle | Startup behavior |
| --- | --- | --- |
| `systemd` | Separate manager and core units | Native units are installed for this instance |
| `openrc` | Separate manager and core services | Native services are installed for this instance |
| `external` | Detached manager/core pair | Interactive `clashtui` starts it on demand; add `service run` to the environment startup entry for reboot recovery |

Check state with:

```bash
clashtui --instance=/srv/clashtui service status --json
clashtui --instance=/srv/clashtui daemon status --json
```

`service` commands refer to the Mihomo core unit; `daemon` commands refer to the
manager. On native backends, `daemon stop` stops the manager and leaves Mihomo
running. The TUI System page can stop or restart the core (`X` or `R`, with
confirmation). `service remove` unregisters the core unit and preserves
instance data. For an external backend, `service run` owns both processes;
`SIGTERM` to the launcher stops both.

`service install` and `service remove` do not edit an external startup entry.
Use the exact command shown by setup in the environment's existing startup
configuration. Native service registration shows privileged actions before
they are applied.

## Profiles and refresh

Profiles are managed by stable IDs and can use a remote subscription URL or a
local Mihomo YAML file. The desired source, schedule, settings, and selections
are synchronized through the private user YAML. Use `profile add`, `profile
refresh`, and `profile use` for the corresponding CLI operations; see
[CLI-USAGE.md](./CLI-USAGE.md#profiles).

Remote profiles can refresh manually or on their saved schedule. Local file
profiles do not refresh on a schedule. Schedule intervals are 300 to 604800
seconds. Editing an interval updates future scheduling; it does not immediately
download the subscription. A failed candidate keeps the previous known-good
generation.

## Core maintenance

The core is versioned separately from the npm package and instance data:

```bash
clashtui --instance=/srv/clashtui core --json status
clashtui --instance=/srv/clashtui core --json update
clashtui --instance=/srv/clashtui core --json rollback
```

Core downloads use verified release metadata and digests. A failed update keeps
the prior core. Updating ClashTui itself does not update or restart Mihomo.

## Configuration and scripts

The user-owned YAML under `${XDG_CONFIG_HOME}/clashtui/` when `XDG_CONFIG_HOME`
is absolute (otherwise `$HOME/.config/clashtui/`) is the desired settings
source. The daemon watches external changes and writes TUI/CLI edits back
atomically. Invalid YAML, a failed script, or a rejected Mihomo candidate
leaves the last known-good runtime in place.

Scripts beside the YAML are trusted local code and run as the instance user.
They are not sandboxed and do not inherit service-registration privileges.
Protect and back up the YAML and scripts with the instance directory; see
[STORAGE-LAYOUT.md](./STORAGE-LAYOUT.md).

## Diagnostics and network scope

`clashtui doctor` is read-only. The optional `--network` check is the only
doctor path that contacts public endpoints. Setup probes ports and TUN within
the current Linux environment; it does not kill a listener, change host routes,
configure host port publishing, or change the system proxy. TUN starts disabled
and requires an accessible `/dev/net/tun` plus `CAP_NET_ADMIN` when enabled.
See [DIAGNOSTICS.md](./DIAGNOSTICS.md) for result semantics and errors.
