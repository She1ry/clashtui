# Proposal

## Why

The English and Chinese getting-started guides still teach the retired upstream runtime, including unsupported config directories and commands. Readers need one accurate path from installation through managed-instance setup and everyday use.

## What Changes

- Rewrite both getting-started guides around the supported Mihomo-on-Linux managed-instance workflow.
- Explain source and release installation, first-run setup, instance selection, current CLI and TUI operations, backups, upgrades, and troubleshooting using the maintained docs as the source of truth.
- Remove retired `config.yaml`/`clashtui.db`, `--config-dir`, old profile/service/update commands, and sing-box instructions.
- Point every CHANGELOG comparison link, including Unreleased, at `She1ry/mihomo-tui`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None. This is a documentation-only change and does not alter product behavior; `skip_specs: true` is set for this reason.

## Impact

Only `docs/getting_started_en.md`, `docs/getting_started_zh.md`, `CHANGELOG.md`, and the OpenSpec change artifacts are affected. No code, package, API, or runtime behavior changes.
