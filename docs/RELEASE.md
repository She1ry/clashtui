# CI and release publication

Language: [English](./RELEASE.md) | [中文](./RELEASE_ZH.md)

ClashTui is released from the public repository `She1ry/clashtui`. Its first
source push uses a reviewed working-tree snapshot and a new Git root commit;
the private `She1ry/mihomo-tui` repository and its history stay private. A
clean history is only one part of the review: inspect every included file for
private content before pushing.

The first stable release is planned as `v1.0.0`. It is not available until the
tag and its release assets appear on the public [Releases page](https://github.com/She1ry/clashtui/releases).

## Before the first public push

- Build a curated snapshot from the reviewed working tree. Do not copy `.git`,
  old branches, tags, or commit ancestry.
- Omit local `.agents/` authoring skills and unreferenced retired sing-box
  contribution templates; keep the Mihomo-only refusal checks.
- Check every included file for credentials, real subscription URLs, personal
  paths, logs, private configuration, and unrelated personal material.
- Keep synthetic examples on reserved `.invalid` domains. Preserve the MIT
  license and required project/source attribution.
- Confirm the snapshot's Git index contains only intended project files and
  that the old repository remains private.

After pushing, verify that `She1ry/clashtui` has a new root history and that the
anonymous repository view exposes only the reviewed snapshot.

## CI gates

`.github/workflows/ci.yml` runs the TypeScript package on Node.js 22 and 24,
including `npm ci`, `npm run typecheck`, and `npm test`. A separate package job
builds and packs the npm package, installs the tarball into a clean prefix,
checks both `clashtui` and `clashtui-daemon`, and uploads the package artifact.
Acceptance uses isolated instances and fake services; it does not modify a live
instance or host proxy.

## Tag and version agreement

The release workflow checks the requested tag against
`packages/clashtui/package.json`, the changelog, and the bootstrap's
`PINNED_TAG` before uploading assets. The first stable release uses package
version `1.0.0` and tag `v1.0.0`. A prerelease suffix such as `-alpha.1` or
`-rc.1` makes the GitHub Release a prerelease. A stable tag is not described as
a preview. Existing tags are never moved or force-pushed.

Pushing `main` updates source code; it does not publish a release. A `v*` tag
starts the release workflow. Create or push a release tag only as part of an
explicit release request, after the acceptance and privacy gates pass.

## Release assets

Every release contains four versioned files:

- `clashtui-node-<tag>.tgz` and its `.sha256` sidecar;
- `clashtui-bootstrap-<tag>.sh` and its `.sha256` sidecar.

Stable releases also contain four unversioned aliases (`clashtui-node.tgz`,
`clashtui-bootstrap.sh`, and their `.sha256` sidecars). Prereleases do not
publish or update these aliases. The default installer uses GitHub's latest
release asset URL to follow the latest stable release.

The bootstrap checks Linux, `amd64`/`arm64`, Node.js 22+, npm, and an absolute
installation prefix. It verifies the package checksum before installation.
The tarball contains the CLI, daemon, service templates, package metadata, and
license; Mihomo core binaries are downloaded and verified separately by the
manager.

## Install the latest stable release

The normal user command follows the latest stable release automatically:

```sh
curl -fsSL https://github.com/She1ry/clashtui/releases/latest/download/clashtui-bootstrap.sh | sh
```

## Verify or install one exact release

For release acceptance or a fixed-version install, wait until the tag and assets
are visible. Then download and verify them:

```bash
tag=v1.0.0
gh release download "$tag" --repo She1ry/clashtui --pattern 'clashtui-*'
sha256sum -c "clashtui-bootstrap-$tag.sh.sha256"
sha256sum -c "clashtui-node-$tag.tgz.sha256"
sh "clashtui-bootstrap-$tag.sh" --from "./clashtui-node-$tag.tgz"
```

The first stable release is complete only after an anonymous client can fetch
the repository and each release asset without GitHub authentication, and the
downloaded checksums match. The bootstrap can also download the package itself
from that public release.

## Install from source

```bash
git clone https://github.com/She1ry/clashtui.git
cd clashtui/packages/clashtui
npm ci
npm run install:linux -- --prefix "$HOME/.local"
```

See [INSTALL-LINUX.md](./INSTALL-LINUX.md) for first-run setup, upgrade,
rollback, and service handling. A package rollback reinstalls an older tarball;
it does not downgrade instance or YAML schemas. Keep a matching backup before
upgrading across a schema change.

## Local release checks

```bash
cd packages/clashtui
npm ci
npm run typecheck
npm test
npm pack
```

Run the clean-prefix installer and Linux service-mode acceptance before the
release tag. The documented matrix distinguishes tested combinations from
best-effort Linux environments.
