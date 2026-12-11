# Proposal

## Scope update (2026-11-29)

After parity acceptance, the owner narrowed the product scope to **Mihomo on
Linux**. sing-box is no longer a supported release target: its remaining
TypeScript paths are retained from the port but are not acceptance-blocking,
and sing-box-specific CLI selection/update and TUI template generation are
explicitly unsupported. macOS and Windows code paths are likewise retained
from upstream but are not built, tested or supported by this release.

This is an accepted, owner-approved deviation from the original “preserve all
existing CLI/TUI behavior” goal. The Mihomo CLI/TUI migration itself is
complete. The Rust source/build path is gone; the previously installed host
binary remains available as a manual fallback (see `docs/RUST-ROLLBACK.md`).

## Why

The Rust CLI and TUI are costly to rebuild on this machine: the user has observed multi-minute builds and a `target` directory above 3 GB, while JavaScript/TypeScript and Python are already part of their daily workflow. A single TypeScript implementation should reduce maintenance friction and avoid Rust build artifacts while preserving the project's existing CLI and TUI behavior.

## What Changes

- Replace the project's Rust CLI implementation with a TypeScript CLI running on Node.js.
- Replace the project's Rust TUI with a TypeScript TUI and retain its current pages, workflows, and keyboard-driven operation.
- Preserve existing Mihomo command names, flags, environment variables, configuration formats and locations, deployment safety guarantees, and extension behavior unless a compatibility exception is explicitly documented. The 2026-11-29 Mihomo-only scope decision is the exception for sing-box and non-Linux platforms.
- Migrate the Linux project entry points, packaging, and user documentation to TypeScript/Node.js; retire Rust build and release paths after parity is established.
- Treat this as an implementation migration: do not add product features or intentionally change observable behavior on the supported Mihomo/Linux surface.
- Exclude `examples/mihomo-cli`; it is a separate Bash example, not part of this project migration.

## Capabilities

### New Capabilities

None. The migration preserves existing behavior.

### Modified Capabilities

None. No OpenSpec capabilities currently exist in this repository, and this change does not intentionally alter user-visible requirements. `skip_specs: true` records that this is an implementation-only migration.

## Impact

- Replaces the Rust CLI and TUI source and build path with a TypeScript/Node.js application.
- Affects command parsing and output, TUI rendering and input, config/state persistence, profile and template processing, service/process control, Mihomo controller access, extension hooks, packaging, CI, and documentation.
- Requires a Node.js runtime at installation/use time; deployment must document the supported Node version and install or bundle dependencies consistently.
- Requires preserving existing data formats and filesystem safety/rollback behavior so users can migrate without resetting configuration or losing profiles.
