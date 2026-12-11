# Acceptance record — `optimize-tui-daily-experience`

Evidence for section 5. Every entry below was produced by running the command
against the working tree; nothing here is inferred from a design document.

## 5.1 Mutation checks

Method: apply the listed edit, `npm run build`, run the named test with
`--test-name-pattern`, restore the file, rebuild. A verdict of **caught** means
the target test failed under the mutation and passed after the restore.

| # | defect fix | mutation applied | verdict |
| --- | --- | --- | --- |
| 1 | one status read in flight (`loadStatus` dedupe) | drop `if (statusRead.current !== null) return …` | **caught** — `tui-overview-sampling` › *a slow sample never overlaps the next one* |
| 2 | a late group-test result stays with its group | drop the group prefix filter in `mapMeasurements` **and** the `identity.group !== nodes.group` guard in `applyResults` | **caught** — `tui-proxies-daily` › *a late result for the group left behind…* |
| 3 | opened log lines are reachable (window clamp) | drop the `offset` clamp **and** the `Math.max(1, …)` floor in `logWindow` | **caught** — `tui-logs-daily` › *the window counts from the tail…* |
| 4 | the log follow stops when the page closes | remove `route` from the follow effect's dependency list | **caught** — `tui-logs-daily` › *following reads every five seconds and stops when the page is left* |
| 5 | a paused log window keeps the lines on screen | make the anchor lookup miss (`index < -1`) | **caught** — `tui-logs-daily` › *moving up pauses and keeps the same lines…* |
| 6 | a dead controller log stream reserves a banner row | drop `(route === 'logs' && logsStreamError !== null)` from the layout banner | **caught** — `tui-production` › *Logs covers empty and stream-error states* |
| 7 | the connections cursor follows the visible row | drop the cursor settling **and** the `contentCursor === null` fallback in `connections.close` | **caught** — `tui-connections-daily` › *a failed close reports the daemon reason…* |
| 8 | an unreported connection counter stays `null` | `downloadBytes: row.download` | **caught** — `tui-connections-daily` › *the adapter keeps an unreported counter as null* |
| 9 | subscription feedback never echoes the URL | return the raw daemon message instead of `redactUrl(...)` | **caught** — `tui-subscription-form` › *a failed import keeps both values…* |
| 10 | duplicate subscription names are refused | `if (false)` for the name check | **caught** — `tui-subscription-form` › *validation refuses empty, duplicate and non-http…* |
| 11 | a failed import keeps the URL draft | resubmit the form with the URL cleared | **caught** — `tui-subscription-form` › *a failed import keeps both values…* |
| 12 | profiles show the real draft ("未保存") | force the interval suffix to `已保存` | **caught** — `tui-production` › *the schedule can be edited in the TUI…* |
| 13 | activity is newest-first | return `0` from the comparator in `daily-view.ts` **and** in the loader | **caught** — `tui-activity-daily` › *orders by time, newest first…* |
| 14 | the activity pager is always visible | empty the card suffix | **caught** — `tui-activity-daily` › *the newest page comes first and the pager walks the history* |
| 15 | the activity detail is an inline pane, not a modal | reopen the legacy overlay | **caught** — `tui-activity-daily` › *the detail closes with Esc and never cancels* |
| 16 | connection/activity cards fit the content area | give the card `body + 2` rows | **not caught** — see below |

### Not caught, and why

- **#16 card height.** The guard keeps a card from claiming more rows than the
  page has. Ink clips at the terminal boundary either way, so the rendered text
  is identical and no assertion can distinguish the two variants. The guard is
  kept because it is *correct* (a card must not outgrow its page), but this
  record does not claim test evidence for it.
- Two earlier attempts produced **build failures**, not passes: a mutation that
  made `draft` unreachable broke `strictNullChecks`, and one that made the
  sorted array `never[]` broke the types. Those were replaced with type-safe
  mutations (#12, #13) rather than recorded as success.
- Two guards turned out to be **redundant pairs** rather than single points:
  the group scoping and the `applyResults` guard (#2), and the cursor settling
  and the close fallback (#7). Mutating either one alone does not fail a test;
  mutating both does. The pairs stay because each defends a different caller,
  and this record states that no single-line mutation pins them.

## 5.2 Visual baselines

- The nine section-1 baselines (overview/proxies/profiles at 120×36, 80×24,
  60×18) were approved by the user on 2026-12-04 and are unchanged; their
  rendering path was not modified after approval.
- The twelve section-4 baselines (connections/logs/activity/system at the same
  three sizes) and their representative states were generated with
  `node scripts/preview-tui.mjs --suite daily` and pinned with
  `CLASHTUI_UPDATE_GOLDEN=1 node --test test/tui-daily-prototypes.test.mjs`.
  The user approved all twelve on 2026-12-04 (recorded in
  `docs/UI-DAILY-REVIEW.md` as `section-4 decision: approved`), after the
  previews were regenerated with the `…` truncation marker and the wider
  duration format. The nine section-1 baselines were not part of that decision.
- `docs/ui-previews/optimize-tui-daily-experience/manifest.json` records
  `backendRequests: 0` for the run that produced all 40 frames.

## 5.3 Typecheck and test run

```
cd packages/clashtui
npm run typecheck   # tsc --build tsconfig.json — clean
npm test            # 927 tests, 927 pass, 0 fail (~148 s)
```

The suite includes the PTY tour (`test/tui-pty.py`): 76 checks over seven pages
at 120×36/80×24/60×18, a live resize, the four section-4 pages at 80×24,
`NO_COLOR`, a CJK profile name, SIGINT/SIGTERM terminal restoration and a clean
`q` exit. Every TUI test talks to `fixedIpcClient` or a loopback fake; the
isolation audit asserts no fixture opens a socket, a controller or a real
instance, and the daily preview manifest records `backendRequests: 0`.

## 5.4 OpenSpec validation

```
openspec validate optimize-tui-daily-experience --strict   # valid
openspec instructions apply --change optimize-tui-daily-experience --json
  # {'total': 27, 'complete': 27, 'remaining': 0}
```
