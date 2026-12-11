# ClashTui Getting Started

ClashTui manages **Mihomo on Linux** through a per-instance manager. The terminal UI and CLI talk to that manager; setup installs Mihomo as a separate service. This guide covers the maintained workflow.

Language: [English](./getting_started_en.md) | [中文](./getting_started_zh.md)

## Requirements

ClashTui supports Linux on `amd64` and `arm64`, with Node.js 22 or newer and npm. Setup does not reject a distribution by ID. It uses systemd or OpenRC when detected; otherwise it prints a foreground command for an existing startup entry. Native service registration may require administrator permission. Setup shows each privileged command and waits for confirmation before applying the plan.

## Install

Choose a published release or install from the source repository.

### Install from a published release

The first stable tag is planned as `v1.0.0`. Use it only after it appears on the [Releases page](https://github.com/She1ry/clashtui/releases). Stable assets will be available after the reviewed source snapshot and release are published.

```bash
tag=v1.0.0
gh release download "$tag" --repo She1ry/clashtui --pattern 'clashtui-*'
sha256sum -c "clashtui-bootstrap-$tag.sh.sha256"
sha256sum -c "clashtui-node-$tag.tgz.sha256"
sh "clashtui-bootstrap-$tag.sh" --from "./clashtui-node-$tag.tgz"
```

The bootstrap checks Linux, architecture, Node.js, npm, and the package checksum, then installs under `$HOME/.local` and opens first-run setup. systemd, OpenRC, and no-init hosts can all install; the detected service mode changes setup, not bootstrap eligibility. The bootstrap never elevates by itself. If the stable assets are not published yet, use a source checkout with authorized repository access.

To install only the package and run setup later, use the verified tarball directly:

```bash
npm install --global --prefix "$HOME/.local" "./clashtui-node-$tag.tgz"
```

### Install from source

This route installs the code from the public release repository checkout:

```bash
git clone https://github.com/She1ry/clashtui.git
cd clashtui/packages/clashtui
npm ci
npm run install:linux -- --prefix "$HOME/.local"
```

Add the user-level bin directory to your `PATH` if needed, then start the program:

```bash
export PATH="$HOME/.local/bin:$PATH"
clashtui --version
clashtui
```

The version from a clean clone should not include `-dirty`. The detailed installation, rollback, and service-removal instructions are in [INSTALL-LINUX.md](./INSTALL-LINUX.md).

## First run

With no instance selected and no default instance configured, `clashtui` opens the setup wizard. The default instance directory is `${XDG_DATA_HOME:-$HOME/.local/share}/clashtui/default`. The wizard checks the host, asks for the instance and service settings, and shows a plan before making system changes. Review it and confirm only if the listed paths, ports, user, core version, and service names are right.

Fresh setup creates a managed instance and installs a verified Mihomo core. It does not import retired direct-write files or delete old files. When an existing managed v2 instance starts with no user YAML, the migration exports its profiles and settings to `clashtui.yaml` without replacing the active generation. A fresh instance starts without a subscription; add one from the Profiles page or with `profile add`.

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

The manager and Mihomo core have separate lifecycles. With systemd/OpenRC, native manager and core services are independent; stopping the manager does not stop Mihomo. For a no-init instance, setup prints `clashtui --instance=<DIR> service run`, which supervises both processes in the foreground. Put that command in the environment's existing startup entry. The launcher starts again only when that entry calls it, and `SIGTERM` stops its children. ClashTui does not edit the outer startup entry.

```bash
clashtui daemon status
clashtui daemon start
clashtui daemon stop
clashtui service status
clashtui service start
```

These native-unit commands apply to systemd/OpenRC instances. For external/no-init instances, use the printed `service run` command instead of `daemon start` or `service start`. Setup shows the service plan before registering native units. Removing services keeps instance data. More detail is in [INSTALL-LINUX.md](./INSTALL-LINUX.md#removing-services).

## Upgrade and backup

Upgrade the program by installing a newer verified package into the same prefix. The package and the Mihomo core are maintained separately: upgrading ClashTui does not update or restart the core. Use `clashtui core update` and `clashtui core rollback` for core maintenance.

The instance directory contains state, sources, generations, the runtime pointer, and core binaries. The user YAML and `<profile-id>.js` scripts live separately under the XDG config directory, so back up both locations. For a native instance, stop the core from the TUI System page (`X`, confirm), exit the TUI, then stop the manager. For an external instance, stop the foreground `service run` process with `SIGTERM`.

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
- **The manager is not running:** start it for the selected instance with `clashtui --instance=/path/to/instance daemon start`.
- **No profiles are listed:** add a URL or local Mihomo profile from the Profiles page or use `profile add`.
- **Setup reports a port conflict:** choose another port or exit. The probe runs in the current network namespace, fails closed if it cannot establish availability, and never stops the listener.
- **TUN cannot be enabled:** provide `/dev/net/tun` and `CAP_NET_ADMIN` to the current environment, or keep TUN disabled. No host route, port mapping, or system proxy is changed.
- **No systemd or OpenRC:** use the foreground `service run` command in the environment's existing startup entry; restart behavior depends on that entry calling the command.
- **Setup is interrupted:** run `clashtui` again; setup reuses verified steps and reports anything still pending.

Use `clashtui doctor` for read-only diagnostics. For command-specific output and recovery details, see [CLI-USAGE.md](./CLI-USAGE.md) and [INSTALL-LINUX.md](./INSTALL-LINUX.md).
