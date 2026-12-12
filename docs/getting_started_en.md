# ClashTui Getting Started

ClashTui manages **Mihomo on Linux** through a terminal interface. It does not provide subscriptions or proxy nodes.

Language: [English](./getting_started_en.md) | [中文](./getting_started_zh.md)

## Requirements

Linux on `amd64` or `arm64`, Node.js 22 or newer, npm, and `curl`. If you do not have Node.js, install the [Node.js LTS release](https://nodejs.org/en/download) first.

## Install the latest stable release

For most users, copy this one command into a terminal:

```sh
curl -fsSL https://github.com/She1ry/clashtui/releases/latest/download/clashtui-bootstrap.sh | sh
```

The installer downloads the latest stable version, checks its SHA-256, installs it under `$HOME/.local`, and opens first-run setup. You do not need to choose a tag or download checksum files. The installer does not elevate automatically. Setup shows the actions it plans to take and asks before confirming system changes. If a requirement is missing, it explains what to fix and stops.

## First run

When setup finishes, ClashTui opens in your terminal. To open it again later, run:

```sh
$HOME/.local/bin/clashtui
```

To start using your own subscription:

1. Press `3` to open **Profiles**, then press `a` and enter your Mihomo subscription URL.
2. Select the profile and press `u` to use it.
3. Press `2` to open **Proxies**, then select a proxy.

Press `?` for help and `q` to quit. ClashTui does not change your system proxy settings. On a host without systemd or OpenRC, setup displays an extra startup command; see [Linux installation](./INSTALL-LINUX.md) for details.

The commands and setup details below are optional if you only want to install and use ClashTui.

## Install from source (developers)

```bash
git clone https://github.com/She1ry/clashtui.git
cd clashtui/packages/clashtui
npm ci
npm run install:linux -- --prefix "$HOME/.local"
```

The version from a clean clone should not include `-dirty`. For pinned releases, offline packages, rollback, and service removal, see [INSTALL-LINUX.md](./INSTALL-LINUX.md).

## Select an instance

The default instance is selected automatically. To select another instance, put the global option before the command:

```bash
clashtui --instance=/srv/clashtui status
```

Or set the environment variable for your shell:

```bash
export CLASHTUI_INSTANCE=/srv/clashtui
clashtui status
```

`--instance=<DIR>` selects an existing managed instance; it does not initialize or repair a directory. See [INSTALL-LINUX.md](./INSTALL-LINUX.md#after-setup) for instance setup and selection details.

## Use the terminal UI

Run `clashtui` to open the selected managed instance. Press `?` for help, `Ctrl+K` to search available actions, and `q` to exit.

| Key | Page | Common actions |
| --- | --- | --- |
| `1` | Overview | `e` check exit IP, `p` open Proxies, `f` refresh the active profile, `S` switch profile |
| `2` | Proxies | `j`/`k` move, `Enter` select a node, `t` test the current group, `/` filter, `]` change group |
| `3` | Profiles | `a` add a profile, `u` use it, `f` refresh, `e` edit its refresh interval, `X` remove it |
| `4` | Connections | `Enter` inspect, `x` close one connection, `X` close all after confirmation |
| `5` | Logs | `Space` pause or follow, `j`/`k` scroll, `/` filter, `c` clear the local view |
| `6` | Activity | `Enter` inspect an operation, `f` filter, `n`/`p` change page, `c` cancel a running operation |
| `7` | System | `m` change mode, `Enter` save settings, `R` restart, `X` stop, `U` update, `B` roll back the core |

Destructive actions ask for confirmation. For the complete key map and workflow details, see [TUI-GUIDE.md](./TUI-GUIDE.md).

## Use the CLI

The CLI uses the same managed instance as the TUI. These examples use the default instance; add `--instance=/path/to/instance` before a command to select another one.

```bash
clashtui status
clashtui doctor
clashtui profile list
clashtui profile add --name home --url https://example.invalid/subscription
clashtui profile refresh --name home
clashtui profile use --name home
clashtui core status
clashtui core update
clashtui core rollback
```

Use `profile add --file ./profile.yaml` for a local Mihomo profile. Profiles are refreshed explicitly or by their configured schedule. A file profile cannot be scheduled. `doctor` is read-only; its `--network` option is the only diagnostic that makes an external network check.

For JSON output and command options, see [CLI-USAGE.md](./CLI-USAGE.md). Script bindings and advanced overrides are documented in [EXTENSION-HOOKS.md](./EXTENSION-HOOKS.md).

## Edit the user configuration

The private desired-configuration file is `${XDG_CONFIG_HOME}/clashtui/clashtui.yaml` when `XDG_CONFIG_HOME` is absolute; otherwise it is `$HOME/.config/clashtui/clashtui.yaml`. It stores supported profile sources, refresh schedules, common ports, TUN, and UI language. TUI/CLI changes are written back to the same file; valid external edits are reconciled by the manager. Unknown keys and invalid values are reported without replacing the last known-good runtime.

TUN is disabled in a fresh file. Enabling it requires an accessible `/dev/net/tun` and `CAP_NET_ADMIN` in the current Linux environment. A matching `<profile-id>.js` beside the YAML automatically enables that profile's script. Scripts are trusted local code, run with the current user's permissions, and should be backed up with the YAML. See [STORAGE-LAYOUT.md](./STORAGE-LAYOUT.md) for the supported fields and file permissions.

## Manager and core services

The manager and Mihomo core have separate lifecycles. With systemd/OpenRC, native manager and core services are independent; stopping the manager does not stop Mihomo. A no-init instance starts automatically after setup confirmation, and later interactive `clashtui` runs check and start the detached manager/core launcher before opening the TUI. Closing the TUI or disconnecting SSH does not stop the services; the private startup log is at `<instance>/run/startup.log`. To start after a VM or container reboot, put `clashtui --instance=<DIR> service run` in the environment's existing startup entry. `SIGTERM` stops its children. ClashTui does not edit the outer startup entry.

```bash
clashtui daemon status
clashtui daemon start
clashtui daemon stop
clashtui service status
clashtui service start
```

These native-unit commands apply to systemd/OpenRC instances. For external/no-init instances, run `clashtui` to start the manager/core pair; `service run` belongs in the environment startup entry for reboot recovery. Setup shows the service plan before registering native units. Removing services keeps instance data. More detail is in [INSTALL-LINUX.md](./INSTALL-LINUX.md#removing-services).

## Upgrade and backup

Upgrade the program by installing a newer verified package into the same prefix. The package and the Mihomo core are maintained separately: upgrading ClashTui does not update or restart the core. Use `clashtui core update` and `clashtui core rollback` for core maintenance.

The instance directory contains state, sources, generations, the runtime pointer, and core binaries. The user YAML and `<profile-id>.js` scripts live separately under the XDG config directory, so back up both locations. For a native instance, stop the core from the TUI System page (`X`, confirm), exit the TUI, then stop the manager. For an external instance, read the launcher PID from `service status --json` and send it `SIGTERM`.

```bash
instance="$HOME/.local/share/clashtui/default"
# XDG_CONFIG_HOME is used only when it is absolute.
case "${XDG_CONFIG_HOME:-}" in /*) config_base="$XDG_CONFIG_HOME" ;; *) config_base="$HOME/.config" ;; esac
config_root="$config_base/clashtui"
# Native backend only: after stopping the core in the TUI, stop the manager.
clashtui --instance="$instance" daemon stop
tar -C "$(dirname "$instance")" -czf "clashtui-instance-$(date +%Y%m%d-%H%M%S).tgz" "$(basename "$instance")"
tar -C "$(dirname "$config_root")" -czf "clashtui-user-config-$(date +%Y%m%d-%H%M%S).tgz" "$(basename "$config_root")"
```

Restore both archives to their original paths before starting the instance. Keep these archives private because they contain subscriptions and scripts. Package rollback reinstalls the previous package; it does not downgrade instance state or YAML. See [INSTALL-LINUX.md](./INSTALL-LINUX.md#upgrade-and-rollback) for the full procedure.

## Troubleshooting

- **Node.js version error:** check `node --version` and ensure the `node` found through `PATH` is version 22 or newer.
- **`clashtui` is not found:** add `$HOME/.local/bin` to `PATH` and open a new shell.
- **The external manager is not running:** interactive `clashtui --instance=/path/to/instance` starts the manager/core pair automatically; native instances use the printed `daemon start` command.
- **No profiles are listed:** add a URL or local Mihomo profile from the Profiles page or use `profile add`.
- **Setup reports a port conflict:** choose another port or exit. The probe runs in the current network namespace, fails closed if it cannot establish availability, and never stops the listener.
- **TUN cannot be enabled:** provide `/dev/net/tun` and `CAP_NET_ADMIN` to the current environment, or keep TUN disabled. No host route, port mapping, or system proxy is changed.
- **No systemd or OpenRC:** interactive `clashtui` starts services for the current session. Add `service run` to the environment's existing startup entry to restore them after reboot.
- **Setup is interrupted:** run `clashtui` again; setup reuses verified steps and reports anything still pending.

Use `clashtui doctor` for read-only diagnostics. For command-specific output and recovery details, see [CLI-USAGE.md](./CLI-USAGE.md) and [INSTALL-LINUX.md](./INSTALL-LINUX.md).
