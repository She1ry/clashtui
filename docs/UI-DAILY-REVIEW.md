# Daily dashboard review — Chinese high-density redesign, three fixed-data pages

**Status: approved by the user on 2026-12-04 (task 1.5).** The nine baseline
frames and the representative states below are the approved target. The
production entry point still renders the previous English pages: approval covers
the visual and informational design of these three pages, and the integration
(task 3.1) is a separate step that reuses these components unchanged.

Nothing in this change touches the live instance: generating the previews starts
an isolated loopback fake backend, makes **zero** business requests, reads no
user configuration and opens no production socket.

## What is under review

Three pages of `optimize-tui-daily-experience`, rendered with fixed data at
120×36, 80×24 and 60×18. Each page is a real Ink component that the production
wiring will reuse — there is no HTML mock that could drift from the terminal.

| page | component | the question it has to answer |
| --- | --- | --- |
| Overview | `src/tui/design/daily/overview.ts` | Am I healthy, what is my exit, how fast am I, what is my node and quota — without leaving the screen? |
| Proxies | `src/tui/design/daily/proxies.ts` | Which group is current, which node is in effect, which one is focused, and what did the last test say? |
| Profiles | `src/tui/design/daily/profiles.ts` | Which profile runs, which is only saved, what would switching cost, and did the generation validate? |
| 连接 | [png](ui-previews/optimize-tui-daily-experience/daily-connections-120x36-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-connections-120x36-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-connections-80x24-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-connections-80x24-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-connections-60x18-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-connections-60x18-normal.txt) |
| 日志 | [png](ui-previews/optimize-tui-daily-experience/daily-logs-120x36-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-logs-120x36-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-logs-80x24-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-logs-80x24-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-logs-60x18-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-logs-60x18-normal.txt) |
| 活动 | [png](ui-previews/optimize-tui-daily-experience/daily-activity-120x36-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-activity-120x36-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-activity-80x24-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-activity-80x24-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-activity-60x18-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-activity-60x18-normal.txt) |
| 系统 | [png](ui-previews/optimize-tui-daily-experience/daily-system-120x36-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-system-120x36-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-system-80x24-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-system-80x24-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-system-60x18-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-system-60x18-normal.txt) |

The daily layer is separate from `src/tui/design/pages/`: adding it cannot move
an approved English baseline by a cell, and `tui-prototypes.test.mjs` still
compares those baselines.

## How the previews were produced

```bash
cd packages/clashtui
npm run build
npm run preview:tui:daily        # --suite daily
```

- `test/fixtures/daily-scenarios.mjs` builds every frame from the real
  components with fixed data (`FIXED_NOW = 2026-11-30T12:00:00Z`).
- The frame is rendered through real Ink inside a **PTY** (`script`,
  util-linux) at the exact size, with `TERM=xterm-256color`, `LANG=C.UTF-8` and
  `TZ=UTC`.
- `.ansi` is the exact byte stream Ink painted. `.txt` is the normalized cell
  grid and is byte-identical to the golden the tests compare. `.svg` is the same
  grid as vector text. `.png` is the SVG rasterized with `rsvg-convert` or
  headless Chromium (**developer tools**, never npm dependencies) using
  `Noto Sans Mono CJK SC`, which has the CJK glyphs DejaVu lacks.
- `manifest.json` records `backendRequests: 0`, the fixed clock, the font, and
  per-file byte sizes plus the SHA-256 of every `.txt`.

PNGs are review artifacts, not a cross-machine oracle. The test oracle is the
golden `.txt` frame plus the component and behaviour tests.

## The nine baselines

| page | 120×36 | 80×24 | 60×18 |
| --- | --- | --- | --- |
| Overview | [png](ui-previews/optimize-tui-daily-experience/daily-overview-120x36-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-overview-120x36-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-overview-80x24-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-overview-80x24-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-overview-60x18-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-overview-60x18-normal.txt) |
| Proxies | [png](ui-previews/optimize-tui-daily-experience/daily-proxies-120x36-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-proxies-120x36-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-proxies-80x24-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-proxies-80x24-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-proxies-60x18-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-proxies-60x18-normal.txt) |
| Profiles | [png](ui-previews/optimize-tui-daily-experience/daily-profiles-120x36-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-profiles-120x36-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-profiles-80x24-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-profiles-80x24-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-profiles-60x18-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-profiles-60x18-normal.txt) |

The 60×18 profiles frame is the **detail** side of the list↔detail round trip
the narrow tier uses; the list is the state you return to with `Esc`.

## Representative states

| file | what it shows |
| --- | --- |
| `daily-overview-120x36-loading` | first read still running: `测量中` for rates and exit, `检测中` region, no invented values |
| `daily-overview-120x36-failed` | daemon offline and core stopped: red banner, `不可得`/`未上报`/`从未`, actions disabled with their reasons in the bar |
| `daily-overview-120x36-stale` | reads failing after a good snapshot: old sample marked `旧`, exit marked `旧数据`, reason in the header |
| `daily-overview-120x36-menu` | the focusable `更多 2` control opened: only the hidden actions, `Enter 执行 · Esc 返回` |
| `daily-overview-120x36-disabled` | backend without the fresh-exit capability: the reason is on the exit card and on each disabled action |
| `daily-proxies-120x36-failed` | 40 nodes with no controller: every node disabled, capability reason visible |
| `daily-proxies-120x36-stale` | results from an older read: `结果已过期` and per-row `旧` markers |
| `daily-profiles-120x36-failed` | activation plan blocked, reasons listed, validation failure shown separately |
| `daily-profiles-120x36-disabled` | `Use` disabled with its reason, `更多` focused so the overflow stays reachable |
| `daily-overview-80x24-nocolor`, `daily-proxies-80x24-nocolor` | `NO_COLOR`: no SGR foreground at all, meaning still carried by labels and markers |

## What to check

1. **Overview at 120×36** — brand on one row; daemon/core, mode/TUN, node/delay,
   exit IP *and* region, up/down rate, quota used/total/expiry and the notices
   all on the same screen; the four daily actions reachable in one keystroke.
2. **Proxies** — one node per row, `> ` focus and `●` current in different
   colors, delay/status/test-time columns aligned even for the longest name,
   a 40-node group paged with `↑/↓` counts instead of wrapping.
3. **Profiles** — list and detail side by side, four states that stay apart:
   running / saved / waiting for the next start / not enabled; switching cost,
   plan staleness and validation are separate lines.
4. **80×24** — the same six overview cards pair up; node list and profiles list
   keep their columns; nothing wraps into a second line.
5. **60×18** — overview pages through three labeled blocks instead of dropping
   fields; the navigation row opens a page list; actions overflow into `更多`.
6. **Color** — cyan brand and focus, blue section titles and the value in
   effect, green success, yellow warnings/staleness, red failures, and distinct
   up/down colors, all on the *text*, not only on a rule.

## Scope of what is being approved

Approval covers the **visual and informational design of these three pages at
these three sizes**, including the states listed above. It does *not* yet cover:

- wiring these components into `ProductionApp` (task 3.1 or later),
- the remaining four pages (connections, logs, activity, system — task 4.x),
- the startup fresh exit check and its IPC capability (task 2.x),
- the 5 s / 60 s page observation cadence (task 3.5, 4.2),
- the subscription-link form (task 3.4),
- any change to the existing golden baselines (task 5.2).

Until approval is recorded, those tasks stay unimplemented and the production
entry keeps rendering the approved English design.

## Integration record (task 3.1)

The three pages now render from these components in `ProductionApp`
(`src/tui/app/app.ts`), mapped by `src/tui/app/daily-view.ts`. What that changes
in production, and what it does not:

- the seven pages, their order and the digit routing are unchanged; pages 4–7
  still render the previous components until task 4.x;
- the navigation rail on the three integrated pages uses the Chinese page
  names; pages 4–7 keep the English ones until task 4.x, so the rail changes
  language with the page;
- the daily palette (`preset: 'daily'`, cyan brand) applies to the whole shell;
- a dialog on an integrated page stays inside the daily shell;
- the action bar is the registry's projection in Chinese, with a focusable
  `更多 N` control that opens the hidden actions (task 3.2);
- the fixtures' `↵`/`a`/`s` accelerators were preview placeholders: production
  shows the real registered keys (`u`, `e`, `f`, …). The same actions are
  reachable from the bar, the `更多` menu, the accelerator and command search.

### Section 4 pages

The four pages added in section 4 (tasks 4.1–4.7) have their own baselines. They
are new files; the nine approved frames above were not regenerated.

| page | 120×36 | 80×24 | 60×18 |
| --- | --- | --- | --- |
| 连接 | [png](ui-previews/optimize-tui-daily-experience/daily-connections-120x36-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-connections-120x36-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-connections-80x24-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-connections-80x24-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-connections-60x18-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-connections-60x18-normal.txt) |
| 日志 | [png](ui-previews/optimize-tui-daily-experience/daily-logs-120x36-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-logs-120x36-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-logs-80x24-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-logs-80x24-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-logs-60x18-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-logs-60x18-normal.txt) |
| 活动 | [png](ui-previews/optimize-tui-daily-experience/daily-activity-120x36-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-activity-120x36-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-activity-80x24-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-activity-80x24-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-activity-60x18-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-activity-60x18-normal.txt) |
| 系统 | [png](ui-previews/optimize-tui-daily-experience/daily-system-120x36-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-system-120x36-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-system-80x24-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-system-80x24-normal.txt) | [png](ui-previews/optimize-tui-daily-experience/daily-system-60x18-normal.png) · [txt](ui-previews/optimize-tui-daily-experience/daily-system-60x18-normal.txt) |

Representative states for these pages: `connections-120x36-failed`,
`connections-60x18-stale`, `logs-120x36-stale`, `logs-80x24-nocolor`,
`activity-120x36-failed`, `activity-60x18-disabled`, `system-120x36-failed`,
`system-60x18-stale`.

## Approval

| field | value |
| --- | --- |
| decision | **approved** |
| date | 2026-12-04 |
| scope | nine baseline frames (three pages × 120×36, 80×24, 60×18) plus the representative states above |
| section-4 decision | **approved** |
| section-4 date | 2026-12-04 |
| section-4 scope | twelve new baselines (connections, logs, activity, system at 120×36, 80×24, 60×18) plus the eight representative states listed above; the first nine baselines are unchanged by this decision |
| requested by | implementation agent, task 1.5 |
| notes | the user reviewed the nine baselines and approved them as the target for these three pages; integration, the remaining four pages, the startup exit check, the refresh cadence, the subscription form and any golden update stay out of scope until their own tasks run. A later visual change re-opens review for the affected frames only. |
