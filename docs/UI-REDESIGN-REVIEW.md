# TUI redesign review — three fixed-data prototypes

**Status: approved by the user on 2026-11-30 (task 3.1).** This file records
what was built, how the previews were produced, what a reviewer should check and
the exact scope of the approval. The approval section is written from the user's
explicit decision, not by the implementation agent.

## What is under review

Three pages, built from the new design system (`src/tui/design/`), rendered with
fixed data and no backend:

| page | component | primary question |
| --- | --- | --- |
| Overview | `OverviewScreen` | Does the first screen answer "what is my state, my profile, my exit" and offer the four daily actions? |
| Proxies | `ProxiesScreen` | Can I see the current group, test it, and tell focus from the node in effect? |
| Profiles | `ProfilesScreen` | Can I tell a draft from a saved setting from a setting in effect, and see what `Use` would cost? |

Each page is the real component the production entry point will use in phase 5 —
there is no separate HTML mock that could drift.

## How the previews were produced

```
cd packages/clashtui
npm run build
npm run preview:tui            # writes docs/ui-previews/redesign-tui-experience/
```

- `test/fixtures/prototype-preview-fixture.mjs` renders one scenario through
  real Ink inside a **PTY** (`script`, util-linux) at an exact size, with a
  frozen clock (`2026-11-30T12:00:00Z`), `TERM=xterm-256color`, `LANG=C.UTF-8`,
  `TZ=UTC` and fixed data from `test/fixtures/prototype-scenarios.mjs`.
- The pipeline starts an isolated loopback fake backend. `manifest.json`
  records `backendRequests: 0` — generating a preview performs **no** business
  request, reads no user configuration and opens no production socket.
- `.ansi` is the exact bytes Ink painted; `.txt` is the normalized cell grid and
  is byte-identical to the golden the tests compare; `.svg` is the same grid
  converted to vector text; `.png` is rasterized from the same grid with
  ImageMagick (developer tool, never an npm dependency; a missing `convert`
  fails the run with an explicit message).
- `manifest.json` records per-file byte sizes and the SHA-256 of every `.txt`,
  so an artifact can be traced back to a scenario, page, size and variant.

PNGs are **review artifacts**, not a cross-machine visual oracle. The test
oracle is the golden `.txt` frame plus the component/behaviour tests.

## Baselines (nine frames, one per page and size)

| page | 120×36 | 80×24 | 60×18 |
| --- | --- | --- | --- |
| Overview | [png](ui-previews/redesign-tui-experience/overview-120x36-normal.png) · [txt](ui-previews/redesign-tui-experience/overview-120x36-normal.txt) | [png](ui-previews/redesign-tui-experience/overview-80x24-normal.png) · [txt](ui-previews/redesign-tui-experience/overview-80x24-normal.txt) | [png](ui-previews/redesign-tui-experience/overview-60x18-normal.png) · [txt](ui-previews/redesign-tui-experience/overview-60x18-normal.txt) |
| Proxies | [png](ui-previews/redesign-tui-experience/proxies-120x36-normal.png) · [txt](ui-previews/redesign-tui-experience/proxies-120x36-normal.txt) | [png](ui-previews/redesign-tui-experience/proxies-80x24-normal.png) · [txt](ui-previews/redesign-tui-experience/proxies-80x24-normal.txt) | [png](ui-previews/redesign-tui-experience/proxies-60x18-normal.png) · [txt](ui-previews/redesign-tui-experience/proxies-60x18-normal.txt) |
| Profiles | [png](ui-previews/redesign-tui-experience/profiles-120x36-normal.png) · [txt](ui-previews/redesign-tui-experience/profiles-120x36-normal.txt) | [png](ui-previews/redesign-tui-experience/profiles-80x24-normal.png) · [txt](ui-previews/redesign-tui-experience/profiles-80x24-normal.txt) | [png](ui-previews/redesign-tui-experience/profiles-60x18-normal.png) · [txt](ui-previews/redesign-tui-experience/profiles-60x18-normal.txt) |

Representative states are provided for each page at 120×36 and (where it
changes the layout) 60×18:

| variant | what it shows | files |
| --- | --- | --- |
| `states` | stale snapshot, read failure, failed refresh, testing round, restart impact, invalid draft | `<page>-120x36-states.*`, `<page>-60x18-states.*` |
| `blocked` | global banner (daemon offline / core stopped), disabled actions with reasons, retained content | `<page>-120x36-blocked.*` |
| `disabled` | capability missing (`tests disabled`, `daemon upgrade required`) with visible reasons | `<page>-120x36-disabled.*` |
| `nocolor` | `NO_COLOR` frame: no SGR color, focus/active/status still readable | `<page>-80x24-nocolor.*` |

## What to check

### Every page

1. **Hierarchy** — the most important state is the first thing you see, without
   reading a key/value dump: Overview → daemon/core/profile/exit; Proxies →
   current group and its test round; Profiles → the active profile and its
   activation plan.
2. **Row budget** — the frame never scrolls or pushes the action bar off screen
   at 120×36, 80×24 or 60×18. Secondary sections are dropped before primary
   ones and say `+N section(s) hidden` instead of silently disappearing.
3. **Focus vs value** — `>` marks the focused control, `●` marks the value in
   effect. Moving the cursor never looks like a saved change.
4. **Reachability** — every action shown in the footer exists as a visible
   control; `+N more · C-k search` appears when the bar is full, and help /
   command search list the same registry.
5. **States** — loading, empty, executing, success, failure, offline, stale,
   pending restart and disabled-with-reason are distinguishable without color.
6. **Terminal compatibility** — basic ANSI only, no background paint, no Nerd
   Font glyphs, wide CJK characters keep their cell width, and the no-color
   frames stay readable.

### Overview

- Wide: wordmark, status strip, then `General` / `Traffic & Core` /
  `Profile & Quota` / `Proxy & Egress` and a full-width `Issues & Activity`.
- Compact: the wordmark is gone, the brand is folded into the status line.
- Narrow: no brand row; a stale or unhealthy state still gets a visible
  `health:` line because the status strip is hidden at this size.
- Actions: `Check exit IP`, `Open Proxies`, `Refresh profile`, `Switch profile`.

### Proxies

- Basic controls (filter, sort, round, test capability) are one line.
- The current group and its automatic round are visible; `Testing current
  group` is the wording, never "testing visible nodes".
- Wide: 2–3 node cards; compact/narrow: bounded rows with delay and state.
- Focus and the current node are separate markers; a stale result is labelled
  `stale` in text, not only by color.
- `Test current group` and `Select node` remain distinct actions.

### Profiles

- Wide: list left, detail right. Compact/narrow: list ↔ detail round trip with
  `Esc returns to the list`.
- A draft is marked `unsaved` or `saved, not applied`; `state` says applied /
  pending start / saved.
- The activation plan states the effect (`reload`, `restart`, `pending_start`,
  `blocked`, `unknown`), the concrete impacts and whether the plan is stale; the
  explicit `Use profile` / `Save schedule` buttons are visible, and `Esc cancels
  and keeps the saved value`.
- A destructive action opens a confirmation whose default focus is Cancel (see
  the component tests; the confirm frame is rendered by `ConfirmDialog`).

## Artifact integrity

`npm test` (via `test/tui-previews.test.mjs`) verifies that:

- every baseline `.txt` equals its golden frame in
  `packages/clashtui/test/fixtures/golden/`;
- each `manifest.json` entry matches the byte size and SHA-256 of the file on
  disk;
- the recorded `backendRequests` is `0`;
- the nine baseline ANSI/TXT/SVG/PNG files exist.

Re-generating previews never rewrites goldens (that needs
`CLASHTUI_UPDATE_GOLDEN=1 node --test test/tui-prototypes.test.mjs`), and
running the tests never rewrites previews.

## Approval

| field | value |
| --- | --- |
| decision | **approved** |
| date | 2026-11-30 |
| scope | the nine baseline frames (`overview`, `proxies`, `profiles` at 120×36, 80×24, 60×18) plus the `states`, `blocked`, `disabled` and `nocolor` variants in `docs/ui-previews/redesign-tui-experience/` |
| conclusion | the user explicitly approved this visual baseline and asked implementation to continue with the protocol/action-runtime phase (tasks 4.1–4.8) |

The approval covers the visual baseline only. Subsequent changes to these frames
require a new review; phase 6 pages and phase 7 acceptance artifacts are not
covered by it.


## Seven-page acceptance map

| page | full frames | behaviour tests | manual checks |
| --- | --- | --- | --- |
| Overview | `prototype-scenarios` (3 tiers × 4 variants), `tui-page-frames` | `tui-production` (state, offline snapshot, exit IP), `tui-design` | status strip readable at 60×18; issues card last |
| Proxies | `prototype-scenarios` | `tui-production` (one round per visit, reattach, no select), `daemon-group-test-identity` | group header, tested group, stale marker |
| Profiles | `prototype-scenarios` | `tui-production` (plan-checked Use, Cancel-focused restart, explicit Save), `daemon-profile-use-plan` | detail vs list at 60×18 |
| Connections | `pages-connections-*` (3 tiers) | `tui-production` (filter local, close one, close-all confirm, empty/loading/stale) | focus stays on the id after refresh |
| Logs | `pages-logs-*` (3 tiers) | `tui-production` (pause, filter, view-only clear, stream error, empty) | tail follows; offset survives updates |
| Activity | `pages-activity-*` (3 tiers) | `tui-production` (detail without cancel, disabled cancel reason, running cancel), `tui-input-matrix` | operation detail scrolls; copy is OSC 52 |
| System | `pages-system-*` (3 tiers) | `tui-production` (groups, immediate mode, restart confirm, doctor empty/blocked) | pending-restart wording |

Full-frame truth is the normalized cell grid (`test/fixtures/golden/*.txt`).
PNG/SVG artifacts under `docs/ui-previews/redesign-tui-experience/` are **human
review artifacts only** — they are generated from the same cell grid but are not
compared in CI and are never a cross-machine oracle.

## Terminal compatibility

| environment | evidence |
| --- | --- |
| 120×36 / 80×24 / 60×18 | three-tier frames and PTY runs (`tui-page-frames`, `tui-pty.py`) |
| below minimum | safety frame, no dispatched action (`tui-production`) |
| runtime resize | `tui-production` (route/focus retained), PTY resize to 60×18 |
| basic ANSI / no truecolor | token fallback to 16 colours (`tui-design`) |
| `NO_COLOR` | colors removed, text intact (`tui-design`, PTY asserts no colour SGR) |
| `CLASHTUI_ASCII` / non-UTF-8 locale | ASCII markers (`tui-design`) |
| wide characters (CJK) | two-cell width in table/truncation (`tui-design`), PTY with a CJK profile name |
| normal exit / SIGINT / SIGTERM | PTY tour restores alternate screen, cursor and termios |

## Spec scenario evidence

`management-interface` delta:

| scenario | evidence |
| --- | --- |
| Inspect daily state | `overviewModel` + `tui-production` Overview test |
| Wide overview hierarchy | `overview-120x36-normal` golden |
| Compact overview keeps primary work | `overview-80x24-normal`, `overview-60x18-normal` |
| Wide / Compact / Narrow workspace | `layout.ts` unit tests (`tui-design`) |
| Resize during editing | `tui-production` resize test (route/focus/draft retained) |
| Search daily action | `tui-input-matrix` (Ctrl+K invokes one action) |
| Unavailable action | `tui-input-matrix` disabled reason; `ActionRegistry.invoke` test |
| Shortcut unavailable in a terminal | `registry.acceleratorsFor` + PTY keys |
| Failed refresh retains visible content | `tui-production` offline/read-failure tests |
| Repeated action while waiting | `tui-action-runtime`, `tui-production` duplicate test |
| Global recovery state | `tui-action-runtime` banners, `tui-production` blocked System test |
| Navigate by rail and number | `tui-design` route-table test, `tui-input-matrix` |
| Resize after page order change | `tui-baseline` + `tui-design` |
| Select a node directly | `tui-production` Proxies (Enter → select once) |
| Profile switch requires only reload | `tui-production` Use reload test |
| Profile switch requires disruptive change | `tui-production` restart confirm; `daemon-profile-use-plan` |
| Destructive confirmation defaults safe | `tui-production` close-all/restart Esc tests |
| Cancel / Save edited settings | `tui-production` schedule Save + Esc tests |
| Desktop SSH with basic colors | `tui-design` color fallback |
| No-color fallback | `tui-design`, PTY `NO_COLOR` check |

`proxy-diagnostics` delta:

| scenario | evidence |
| --- | --- |
| Cancel batch test | `tui-action-runtime` (cancel/join), `daemon-group-test-identity` |
| Leave during automatic round | `tui-production` discarded-visit test |
| No open interface | `tui-production` Offline/read-failure and `proxiesModel` stale |
| Providers disagree | `exitIpStale`/`formatExitIp` unit tests |
| Enter Proxies with a selected group | `tui-production` one-round-per-visit test |
| Stay on Proxies | same test: browsing adds no request |
| Change group after entry | same test: `]` adds no probe |
| Re-enter Proxies | `ProxiesVisitController` reattach test |
| Active profile changes during automatic round | `daemon-group-test-identity` late result keeps its generation |


## Final integration and audit (tasks 8.1–8.3)

Run in this order on the isolated checkout; no step installs, restarts, migrates
or touches a real Mihomo, service unit, TUN or proxy:

| command | result |
| --- | --- |
| `npm run typecheck` | exit 0 |
| `npm run build` | exit 0 |
| `npm test` | 731 tests, 0 failed, 0 skipped (~107 s, includes the build) |
| `npm run preview:tui` | 24 preview sets rewritten, `backendRequests: 0`, manifest hashes updated |
| `node --test test/tui-previews.test.mjs` | 4/4, committed artifacts still match the manifest |
| `npm pack --dry-run` | 631 files, `dist` only, 680.6 kB tarball |
| `openspec validate redesign-tui-experience --strict` | valid |

The repository has no formatter or linter configuration (`package.json`
exposes only typecheck/build/test/preview), so format and lint are covered by
`tsc` plus the test suite rather than separate tools. Failures were fixed in
code; no golden was rewritten to hide a difference (the only golden update was
the deliberate page-frame generation, run through
`CLASHTUI_UPDATE_GOLDEN=1 node --test test/tui-page-frames.test.mjs`, which
printed every written file).

Boundary audit (`test/tui-boundaries.test.mjs`, 6/6):

- runtime dependencies are exactly `ink`, `react`, `smol-toml`, `yaml` — no
  `@inkjs/ui`, no testing library;
- one production action system and one focus controller (`ProductionApp`); the
  legacy shell is exported for migration tests only and no production module
  imports it; `src/cli/run.ts` calls exactly one interactive entry;
- design pages import no IPC client, daemon, application use case, state writer
  or controller;
- no periodic probe and no automatic selection: the visit controller schedules
  nothing, the app's single interval polls an already-accepted operation, and
  selection exists only as the explicit user action;
- the view-model layer performs no request.

No service restart, core install/update, profile migration or real-instance
mutation was performed by this change; all of those remain behind separate
explicit user authorization.
