# Final acceptance map (v2 change)

This is the acceptance record for `add-mihomo-management-daemon`. It maps the
eight capabilities and the UI rules to evidence, including explicit gaps. It
does **not** authorize a production migration, archive or release.

## Capabilities

| Capability | Evidence | Status |
| --- | --- | --- |
| `daemon-control` | `test/daemon-ipc.test.mjs` (auth, single owner, dedup, disconnect/restart, queue, recovery), `test/daemon-entry.test.mjs`, `test/operations.test.mjs`, `test/recovery.test.mjs`, `docs/DAEMON-PROTOCOL.md` | Covered by automated tests |
| `managed-mihomo-installation` | `test/setup.test.mjs`, `test/migration.test.mjs`, `test/services-core.test.mjs`, `docs/SERVICE-ACCEPTANCE.md`; service units verified statically and transient systemd independence tested | Systemd sandbox/static; OpenRC runtime unverified; no production service install |
| `management-interface` | `test/tui-v2.test.mjs`, `test/tui-ui.test.mjs`, `test/tui-shell.test.mjs`, `test/tui-pty.py` (63/63), `docs/UI-CONVENTIONS.md`, `docs/TUI-GUIDE.md` | Covered; real Ink frames and PTY |
| `mihomo-only-maintenance` | `test/package-entry.test.mjs`, config/state/service tests, `test/resource-report` script, `docs/DEVELOPMENT.md`; sing-box generation/conversion/core-switch and platform branches removed | Covered; legacy import records retained |
| `profile-overrides` | `test/overrides.test.mjs`, `test/script-actions.test.mjs`, `test/generation.test.mjs`, `test/publish.test.mjs` | Covered |
| `proxy-diagnostics` | `test/diagnostics.test.mjs`, `docs/DIAGNOSTICS.md` | Covered with fake controllers/IP sources; no public network |
| `subscription-profiles` | `test/fixtures-two-airports.test.mjs`, `test/profile-service.test.mjs`, `test/generation.test.mjs`, `test/publish.test.mjs` | Covered |
| `subscription-scheduling` | `test/schedule.test.mjs`, `test/refresh.test.mjs`, `test/transport.test.mjs` | Covered with controlled clocks/downloads |

## UI visual and interaction rules

| Rule | Evidence |
| --- | --- |
| 120×36 / 80×24 / 60×18 layouts | `test/tui-v2.test.mjs` real Ink frames; `test/tui-pty.py` v2 fixture resize checks |
| Focus marker distinct from active selection | `test/tui-ui.test.mjs`, `test/tui-v2.test.mjs` |
| CJK width, no split wide characters, truncation/padding | `test/tui-ui.test.mjs` |
| Bounded viewport around selection | `test/tui-ui.test.mjs`, `test/tui-v2.test.mjs` |
| Modal focus, drafts, Esc/Enter/Tab routing | `test/tui-v2.test.mjs`, PTY fixture modal/search checks |
| Action bar, help, Ctrl+K search share one entry point | `test/tui-v2.test.mjs` |
| Disconnect keeps last snapshot; reconnect re-queries | `test/tui-v2.test.mjs`, PTY fixture endpoint stop/restart |
| Signal exit and terminal restoration | `test/tui-pty.py` SIGINT 130 / SIGTERM 143, alternate screen, cursor, termios |

## Verification commands

```bash
cd packages/clashtui
npm run typecheck
npm test                 # 555 tests, including 63/63 PTY checks
npm run accept           # clean-copy package acceptance
npm run resource -- --idle-seconds 300 --warmup-seconds 10
openspec validate --strict add-mihomo-management-daemon
```

## Explicit gaps / limits

- **No production migration or cutover** was run. Migration plan/apply remains
  a separate explicit user action.
- **No archive or release** is performed by this change.
- OpenRC was not runtime-tested (not installed); only unit templates and tests
  cover it. Systemd evidence is static plus transient-user-unit sandbox, not a
  root-managed production service.
- No 24-hour wall-clock resource run was performed; bounded history/client
  queue pressure and the five-minute idle sample are recorded in
  [`RESOURCE-REPORT.md`](./RESOURCE-REPORT.md). Core RSS/CPU is unavailable
  because no isolated Mihomo binary was supplied.
- The production `~/.config/clashtui` tree, real controller, real proxy and real
  service manager were not contacted by automated acceptance.
