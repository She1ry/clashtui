# Proposal

## Why

Some hosts can download GitHub release assets while direct access to `api.github.com` times out. First-run setup currently resolves Mihomo through that API only, so it cannot install the core even when an accessible GitHub API reverse proxy is available.

## What Changes

- Add an optional environment variable for a GitHub reverse-proxy base used during first-run Mihomo installation; direct GitHub access remains the default.
- Route both release metadata and the selected core asset through the configured mirror while retaining SHA-256, binary identity, and candidate configuration checks.
- Document the setting and explain that a third-party API mirror becomes part of the trust path for release metadata.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `guided-installation`: first-run setup can retrieve Mihomo release metadata and assets through an explicitly configured GitHub mirror.

## Impact

Changes affect first-run release-source wiring, its production assembly tests, and the English and Chinese Linux installation guides. The override applies to first-run core installation; when unset, release metadata and assets continue to use their official GitHub URLs.
