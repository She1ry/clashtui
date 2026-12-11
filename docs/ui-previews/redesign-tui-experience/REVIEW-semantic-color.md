# Semantic color review (restore-tui-semantic-color)

This change restored a palette that had never rendered. The frames below are the
first ones where the semantic roles reach **text** instead of only borders. They
need a human verdict; an agent may not mark this approved.

## What changed, in one line

`tokenStyle()` returned `fg`/`bg`, but Ink's `<Text>` only reads
`color`/`backgroundColor`. Every role was silently dropped. Layout did not change
(the `overview-120x36-normal` text frame keeps sha256 `091fc508…`).

## Machine-checked facts

| check | result |
| --- | --- |
| semantic foreground SGR per colored 120×36 frame | overview 24 · proxies 20 · profiles 16 · system 10 · connections 4 · activity 4 · logs 3 |
| `nocolor` frames | 0 semantic SGR |
| `npm test` | 737 passed, 0 failed |
| backend requests during generation | 0 |
| golden text frames | unchanged for the original 24; 4 new goldens for the new pages |

The `npm test` assertion fails if a colored frame paints no semantic color, and
prints the SGR histogram. Removing the `fg → color` projection reproduces
`90×148 39×148 1×20 22×20` — the original accident.

## Frames to review

All under `docs/ui-previews/redesign-tui-experience/` (`.png` rasterized from the
same frame as `.ansi`):

- Overview — `overview-120x36-normal.png`, plus `-80x24-`, `-60x18-`
- Proxies — `proxies-120x36-normal.png`, plus `-80x24-`, `-60x18-`
- Profiles — `profiles-120x36-normal.png`, plus `-80x24-`, `-60x18-`
- Connections — `connections-120x36-normal.png` *(new)*
- Logs — `logs-120x36-normal.png` *(new)*
- Activity — `activity-120x36-normal.png` *(new)*
- System — `system-120x36-normal.png` *(new)*
- No-color control — `overview-80x24-nocolor.png`

Expected in every colored frame: blue card titles, cyan focused row, green
success values (`daemon: online`, `core: running`, `state: applied`), yellow
warnings, and separate colors for upload and download numbers. The
role-by-role checklist is in `docs/UI-CONVENTIONS.md § Where each role must be
visible`.

## Agent observations (not an approval)

1. **Activity operation state was never colored** — `failed` was not red, `running`
   not green/yellow. **Fixed in this change**: the `state` column now carries
   `succeeded→success`, `failed→danger`, `running`/`queued→warning`, and a
   semantic cell keeps its role even on the focused row.
2. **Connections never colored its byte counters.** **Fixed in this change**: the
   `down`/`up` columns now use `download`/`upload`, so
   `Portable default visual language`'s "upload and download use stable,
   different colors" holds on that page too.
3. **Logs colors only the warning line.** `info` and `debug` lines use the default
   foreground; the page contributes the fewest semantic spans of the seven.
4. **System truncates a doctor summary mid-token** — a card field hard-cuts with no
   ellipsis (a live summary can lose its last digits).
5. **System leaves the lower part of 120×36 empty** while the Settings card
   overflows its own last line.

Items 3–5 are layout/typography, outside this change's "no layout changes"
scope, and remain open.

## Live 120×36 observation (real instance)

The TUI was driven in a real 120×36 PTY against the running daemon, sending only
navigation keys (`1`–`7`, `q`) — no action was executed. Entering Proxies starts
its normal bounded auto-test round; no node selection changed.

| page | semantic SGR | rendered |
| --- | --- | --- |
| Overview | 108 | yes |
| Proxies | 48 | yes |
| Profiles | 39 | yes |
| Connections | 17 | yes |
| Logs | 2 | yes |
| Activity | 36 | yes |
| System | 16 | yes |
| all probed pages with `NO_COLOR=1` | 0 | yes |

Overview's count is higher than its fixture frame because live data carries more
colored fields. Overview was captured from the initial frame: pressing `1` while
already on Overview repaints nothing.

## Reviewer verdict

- [x] Overview / Proxies / Profiles read as designed
- [x] The four new baselines are acceptable as baselines (defects above noted,
      not blocking)
- [x] `nocolor` control still readable

| field | value |
| --- | --- |
| decision | **approved** |
| date | 2026-11-30 |
| notes | User reviewed the frames and replied "没啥问题" (no problems) with the color work, reporting two separate pre-existing defects instead: `core: unknown` and the `fail: profile switched` feedback. Those are out of this change's scope and tracked separately; items 3–5 below stay open. |
