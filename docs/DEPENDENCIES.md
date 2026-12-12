# Dependency boundaries

The shipped package is TypeScript on Node.js >= 22. There is no Rust build and
no native add-on.

Automated setup requires Linux, `amd64`/`arm64`, Node.js 22+, and npm; it does
not reject a distribution by ID. systemd and OpenRC use native service units;
other environments start the manager/core pair on demand from interactive
`clashtui`; the environment's startup entry can call `service run` for reboot
recovery. Combinations outside the acceptance matrix remain best-effort. The
managed instance is the only runtime: `clashtui` talks to its daemon. The
retired direct-write format is not read; a managed v2 instance can be exported
to the user YAML as described in `STORAGE-LAYOUT.md`.

## Runtime dependencies

| Package | Use | Boundary |
| --- | --- | --- |
| `ink` 8 / `react` 19 | TUI rendering | Imported only by `src/tui/*`; the daemon graph must not import them. |
| `yaml` | Mihomo subscription and override parsing/serialization | Used by `src/config/profile.ts`, `src/application/generation.ts`, `src/daemon/production.ts` and the extension snapshot/mixin paths; never for shell interpolation. |
| `smol-toml` | `extensions.toml` settings | Read by `src/extensions/settings.ts`: the script-binding/override feature survived the retirement of the old runtime, so this stays a production dependency. |
| Node built-ins | fs, net, crypto, child_process | Bounded process execution and atomic writes are wrapped in project helpers. |

Production installs use the lockfile and `--omit=dev`. npm packs `dist/`,
`README.md` and `LICENSE`; the service templates are generated strings in
`dist/` and the daemon/IPC code is part of the same artifact.

## Development dependencies

| Package | Use |
| --- | --- |
| `typescript` | Typecheck/build (`tsc --build`) |
| `@types/node`, `@types/react` | Type definitions |

## Policy

- Keep the daemon module graph free of TUI packages. `test/package-entry.test.mjs`
  checks the built daemon entry; architecture tests check IPC-only client reads.
- No dependency may be fetched or installed at runtime. Core releases are
  downloaded only by the explicit, verified maintenance action.
- `npm audit`/CI is the advisory gate; do not add blanket ignores. Checked-in
  fixtures and lockfiles are not rewritten by smoke tests.
- Historical Rust dependency notes are provenance only and do not describe the
  current build.
