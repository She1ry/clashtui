# Proposal

## Why

The root English and Chinese READMEs still introduce ClashTui as a fork, embed old demos, and repeat detailed instructions that now live in the current getting-started guides. The npm package page, package metadata, and CLI help also point at the original repository, so the product's current identity and its install path disagree.

## What Changes

- Reframe both root READMEs as concise product pages for the maintained ClashTui project, using the approved current TUI screenshot and linking to the detailed English and Chinese guides.
- Replace the npm package README's retired direct-write architecture and commands with the managed-instance product and current install/development entry points.
- Point npm repository, homepage, issue, build-version, and CLI-help links at `She1ry/mihomo-tui`; declare the package as MIT while preserving both existing LICENSE files verbatim.
- Remove fork-era wording from current install and extension docs. Reclassify the Rust-era upstream comparison as historical documentation outside the main product navigation, while preserving its provenance record and the radar's external repository source.
- Keep current preview-release, private asset access, Linux setup, no-import, checksum, rollback, and TUN boundaries accurate in the root READMEs.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. This is a documentation and package-metadata change with no runtime capability change; `.openspec.yaml` sets `skip_specs: true`.

## Impact

Affected files include the root README pair, `packages/clashtui/README.md`, npm metadata and CLI repository metadata, install/extension documentation, the documentation index and historical origin page, and documentation checks. No daemon, TUI behavior, proxy configuration, service, or live instance behavior changes.
