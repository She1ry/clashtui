# Development (TypeScript, v2 daemon)

Language: [English](./DEVELOPMENT.md) | [中文](./DEVELOPMENT_ZH.md)

The shipped implementation lives in `packages/clashtui/`. The Rust tree is
historical and is not a build path.

> **Scope:** Mihomo on Linux, managed instance only. The retired direct-write
> runtime has been removed: its root `config.yaml`, `clashtui.db`, sing-box
> records, template engine, and migration commands are not read. A supported
> managed v2 instance can be exported to the new user YAML when that YAML is
> absent. Old direct-write files are left in place. Script bindings and mixins
> are supported on the managed path.

## Requirements

- Node.js >= 22 (LTS) and npm.
- Linux for the maintained daemon/service path.
- `amd64` or `arm64` for released packages and core assets; unlisted Linux
  distributions are not rejected by ID but remain best-effort outside the
  acceptance matrix.
- `mihomo` only for explicit manual runs; tests use fake cores, controllers,
  service managers and IPC endpoints.
- No Rust toolchain, native add-on or optional Node runtime.

## Layout

| Path | Responsibility |
| --- | --- |
| `src/daemon/` | Headless manager entry, assembly, IPC server, operation runner |
| `src/ipc/` | Versioned socket protocol, authenticated client |
| `src/application/` | State/generation/publish, refresh, schedule, transport, recovery, diagnostics |
| `src/config/` | instance paths, profile records, schema-v2 state, schema-v3 service mode and generation inputs |
| `src/service/`, `src/core/` | systemd/OpenRC units, external foreground supervisor, fixed argv, verified core releases |
| `src/setup/` | Read-only host preflight, capability-selected setup plan, first-run wizard |
| `src/cli/` | Parser/help plus the v2 IPC client; no direct business writers |
| `src/tui/` | The managed TUI: IPC-only view model, shell and page workflows |
| `src/operations/` | Durable operation records, epochs and cancellation |
| `src/extensions/` | Retained script/override bindings: `extensions.toml`, mixins, snapshots, deploy plans |

Entry points are `src/cli.ts`, `src/daemon/main.ts` and `src/index.ts`. The
package exposes both `clashtui` and `clashtui-daemon` bins; the daemon graph
must not import Ink or React.

## Build, test and package

```bash
cd packages/clashtui
npm ci
npm run typecheck
npm test                 # build + unit/integration + TUI PTY
npm run accept           # clean-copy package acceptance
npm run measure          # isolated build/size measurements
npm pack
```

`npm test` covers the managed CLI/TUI/daemon surface — parser and help model,
setup preflight/coordinator/wizard, the release bootstrap, the release asset
steps and the documentation command gate — plus the 40-check TUI PTY fixture. Tests inject isolated config roots, fake
controllers, fake service commands and loopback endpoints; they must never use
the live `~/.config/clashtui` tree, the production socket or a public proxy.

The clean-prefix installer (`npm run install:linux`) verifies both bins and
starts the daemon against an empty instance only to prove it resolves and
refuses normally. It never creates a live instance or starts a service.

## Design contracts

- [`V2-DATA-MODEL.md`](./V2-DATA-MODEL.md) — instance/state/generation layout
- [`DAEMON-PROTOCOL.md`](./DAEMON-PROTOCOL.md) — IPC, operations and envelopes
- [`PROFILE-FORMATS.md`](./PROFILE-FORMATS.md) — source/override/generation rules
- [`DIAGNOSTICS.md`](./DIAGNOSTICS.md) — latency, exit IP and doctor
- [`UI-CONVENTIONS.md`](./UI-CONVENTIONS.md) — v2 TUI components and PTY fixture
- [`TUI-GUIDE.md`](./TUI-GUIDE.md) — page lifecycle and interactions
- [`CLI-USAGE.md`](./CLI-USAGE.md) — v2 CLI commands and envelopes
- [`PITFALLS.md`](./PITFALLS.md) — mistakes already made and the rules they imply
- [`FINAL-ACCEPTANCE.md`](./FINAL-ACCEPTANCE.md) — acceptance record

## Historical documents

The Rust implementation, the staged cutover, the migration baseline, the Ink
feasibility spike and the port-era optimization specs are historical. The
current managed-v2 export to user YAML is documented in
[`STORAGE-LAYOUT.md`](./STORAGE-LAYOUT.md); it does not read the retired
direct-write format.
