# ClashTui

**Manage Mihomo from your Linux terminal.** Add profiles, switch proxies, check connections and logs, and manage the Mihomo core from one interface.

Language: [English](./README.md) | [中文](./README_ZH.md)

## Install

Requires Linux (`amd64` or `arm64`), Node.js 22 or newer, and npm. Copy this command into your terminal:

```sh
curl -fsSL https://github.com/She1ry/clashtui/releases/latest/download/clashtui-bootstrap.sh | sh
```

The installer automatically downloads and verifies the latest stable version, installs it in your user directory, and opens first-run setup. You do not need to choose a version or download anything else. To open ClashTui later, run:

```sh
$HOME/.local/bin/clashtui
```

## What you can do

- **Manage profiles:** add your Mihomo subscription or a local YAML file, refresh it, and switch profiles.
- **Choose proxies:** browse proxy groups, select a node, and check its connection.
- **Check activity:** view Mihomo status, active connections, and logs.
- **Manage the core:** start or stop Mihomo, update it, or roll back to the previous version.

![ClashTui overview](docs/ui-previews/optimize-tui-daily-experience/daily-overview-120x36-normal.png)

## Common commands

After adding `$HOME/.local/bin` to your `PATH`, you can also use ClashTui from the command line:

```sh
clashtui status
clashtui profile list
clashtui doctor
```

In the interface, press `?` for help and `q` to quit. To add your subscription, press `3`, then `a`. Select the profile and press `u` to use it. Press `2` to choose a proxy.

## Good to know

- ClashTui manages Mihomo on Linux. It does not provide subscriptions or proxy nodes.
- ClashTui does not change your system proxy settings.
- Run the install command again to update ClashTui. Your profiles and instance data remain in your user directory.

## More help

- [Getting started](docs/getting_started_en.md)
- [Installation and troubleshooting](docs/INSTALL-LINUX.md)
- [Terminal interface guide](docs/TUI-GUIDE.md) · [CLI reference](docs/CLI-USAGE.md)
- [Configuration and backups](docs/STORAGE-LAYOUT.md)
- [Changelog](CHANGELOG.md)

## Contributing

Issues and pull requests are welcome. Read the [development guide](docs/DEVELOPMENT.md) before contributing.
