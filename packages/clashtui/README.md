# clashtui

ClashTui manages **Mihomo on Linux** through a terminal UI, CLI, and per-instance
manager. The package provides the `clashtui` client and `clashtui-daemon` entry.

## Requirements

- Linux on `amd64` or `arm64`.
- Node.js 22 or newer and npm.
- systemd or OpenRC, or an existing startup entry for the foreground supervisor.

Setup checks Linux capabilities rather than distribution IDs. A combination not
listed in the acceptance matrix is best-effort.

## Install a published package

Choose a tag shown on the [Releases page](https://github.com/She1ry/clashtui/releases).
The first stable tag is planned as `v1.0.0`; wait until that release and its assets
are published before using it.

```bash
tag=v1.0.0
gh release download "$tag" --repo She1ry/clashtui --pattern 'clashtui-node-*'
sha256sum -c "clashtui-node-$tag.tgz.sha256"
npm install --global --prefix "$HOME/.local" "./clashtui-node-$tag.tgz"
export PATH="$HOME/.local/bin:$PATH"
clashtui --version
clashtui
```

The first stable release will be published from `She1ry/clashtui` after its
reviewed source snapshot and release assets are ready. For the bootstrap flow,
see the [Linux installation guide](https://github.com/She1ry/clashtui/blob/main/docs/INSTALL-LINUX.md).

## Configuration and development

The user-owned configuration is `clashtui.yaml` under the XDG config directory;
fresh configuration keeps TUN disabled. Keep configuration and sibling
`<profile-id>.js` scripts private. Scripts are trusted code and run with the
current user's permissions.

```bash
npm ci
npm run typecheck
npm test
npm run install:linux -- --prefix "$HOME/.local"
```

See the [getting-started guide](https://github.com/She1ry/clashtui/blob/main/docs/getting_started_en.md),
[CLI reference](https://github.com/She1ry/clashtui/blob/main/docs/CLI-USAGE.md),
and [development guide](https://github.com/She1ry/clashtui/blob/main/docs/DEVELOPMENT.md).
