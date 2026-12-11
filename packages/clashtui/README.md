# clashtui

ClashTui manages Mihomo on Linux through a terminal interface, CLI, and per-instance manager. It does not provide subscriptions or proxy nodes.

## Install and run

You need Linux on `amd64` or `arm64`, Node.js 22 or newer, and npm. Install the latest stable release with one command:

```sh
curl -fsSL https://github.com/She1ry/clashtui/releases/latest/download/clashtui-bootstrap.sh | sh
```

The installer verifies the package, installs under `$HOME/.local`, and opens first-run setup. The detailed [Linux installation guide](https://github.com/She1ry/clashtui/blob/main/docs/INSTALL-LINUX.md) covers requirements and troubleshooting.

## Develop

```sh
npm ci
npm run typecheck
npm test
npm run install:linux -- --prefix "$HOME/.local"
```

See the [getting-started guide](https://github.com/She1ry/clashtui/blob/main/docs/getting_started_en.md), [CLI reference](https://github.com/She1ry/clashtui/blob/main/docs/CLI-USAGE.md), and [development guide](https://github.com/She1ry/clashtui/blob/main/docs/DEVELOPMENT.md).
