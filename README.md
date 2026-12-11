# ClashTui

**Manage Mihomo from your terminal.** ClashTui provides a terminal UI, CLI,
and per-instance manager for Linux.

Language: [English](./README.md) | [中文](./README_ZH.md)

![ClashTui dashboard with the Chinese-default interface](docs/ui-previews/optimize-tui-daily-experience/daily-overview-120x36-normal.png)

## What it does

- Manages URL and local Mihomo profiles, scheduled refreshes, and proxy-group
  selections.
- Shows connections, logs, diagnostics, and operation history.
- Manages the Mihomo core separately from the manager, including verified
  updates and rollback.
- Supports private YAML configuration and optional per-profile scripts/mixins.

## Linux requirements

- Linux on `amd64` or `arm64`.
- Node.js 22 or newer and npm.
- systemd or OpenRC for native service units, or an existing startup entry that
  can run ClashTui's foreground supervisor.

Setup checks capabilities rather than distribution names. Other Linux
distributions may continue when the runtime and architecture checks pass; a
combination outside the documented acceptance matrix is best-effort.

## Install

Use a tag listed on the [GitHub Releases page](https://github.com/She1ry/clashtui/releases).
The first stable release is planned as `v1.0.0`; do not install that tag until
its release assets are published.
Tags with `alpha`, `beta`, or `rc` suffixes are prereleases.

```bash
tag=v1.0.0
gh release download "$tag" --repo She1ry/clashtui --pattern 'clashtui-*'
sha256sum -c "clashtui-bootstrap-$tag.sh.sha256"
sha256sum -c "clashtui-node-$tag.tgz.sha256"
sh "clashtui-bootstrap-$tag.sh" --from "./clashtui-node-$tag.tgz"
```

The bootstrap verifies the tarball against its SHA-256 sidecar before
installation. Its `--dry-run` option shows the plan without downloading or
writing. First-run setup reviews ports, paths, core version, and service actions
before it applies them.

Fresh setup does not import retired direct-write configuration files or delete
them. Existing managed v2 instances export to the new YAML when it is absent.

The public release repository is `She1ry/clashtui`. Stable downloads will be
available after its reviewed source snapshot and release assets are published.

## Configuration and safety

The user-owned configuration is `${XDG_CONFIG_HOME}/clashtui/clashtui.yaml` when
`XDG_CONFIG_HOME` is absolute; otherwise it is `$HOME/.config/clashtui/clashtui.yaml`.
It stores supported profile, schedule, port, TUN, and UI settings. Fresh
configuration keeps TUN disabled. A matching `<profile-id>.js` file beside the
YAML enables a trusted local script for that profile. Keep the YAML and scripts
private because subscription URLs may contain credentials and scripts run with
the current user's permissions.

Manage Mihomo separately with `clashtui core update` and `clashtui core rollback`.

TUN and listening ports are checked in the current Linux environment. ClashTui
does not kill a port owner, configure host port publishing, or change the host
proxy. See the [getting-started guide](docs/getting_started_en.md) for service,
backup, and troubleshooting steps.

## Documentation

- [Linux installation, upgrade, and rollback](docs/INSTALL-LINUX.md) · [中文安装指南](docs/INSTALL-LINUX_ZH.md)
- [TUI guide](docs/TUI-GUIDE.md) · [CLI reference](docs/CLI-USAGE.md)
- [Storage, configuration, and backup](docs/STORAGE-LAYOUT.md) · [中文配置与备份](docs/STORAGE-LAYOUT_ZH.md)
- [Release process](docs/RELEASE.md) · [发布说明](docs/RELEASE_ZH.md) · [Development](docs/DEVELOPMENT.md)
- [Documentation index](docs/README.md) · [中文入门指南](docs/getting_started_zh.md)

## Contributing

Issues and pull requests are welcome. Read [development conventions](docs/development_conventions.md)
before contributing.
