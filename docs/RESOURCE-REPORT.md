# v2 resource report

Measured with `npm run resource -- --idle-seconds 300 --warmup-seconds 10`
on the target machine. The script creates a private v2 instance, starts the
real `dist/daemon/main.js`, warms up, samples `/proc/<pid>/stat` and `/proc/<pid>/status`
for five minutes with no clients, no due schedules, no controller or public
network, then samples the TUI fixture, a script child and a short status load.

| Item | Value |
| --- | --- |
| OS / architecture | Linux `6.8.0-124-generic`, x64, 4 CPUs |
| Node.js | `24.19.0` |
| Date | 2026-11-29 |
| Manager idle RSS (peak) | **70.2 MiB** (budget ≤128 MiB) |
| Manager idle CPU (average) | **0%** (budget ≤0.5% of one core) |
| TUI fixture RSS (peak) | **103 MiB** (8 s sample, PTY) |
| Script child RSS (peak) | **41.3 MiB** (5 s sample) |
| Core RSS/CPU | **not measured** — no isolated core binary was supplied |
| Short status load | 200 requests, RSS +2.6 MiB, then released |
| Completed-history pressure | 1200 accepted, pruned to **1000 records / 480,000 B**, 200 removed |
| History limit | 1000 records / 10 MiB, enforced by `OperationStore` tests |
| Client queue limit | 256 events, slow clients disconnect and reconnect |

## Evidence and limits

- The manager was sampled for the full five-minute idle window after a
  ten-second warm-up. The process was the real daemon entry; the instance and
  `XDG_RUNTIME_DIR` were temporary and removed afterwards.
- The TUI figure is the actual Ink fixture (profiles, v2 shell) running under a
  PTY with fixed data and no daemon connection. It is an upper-bound process
  sample, not a promise for every profile count.
- The script figure is a separate Node child used as the hook-execution
  baseline; it is not the core.
- **No 24-hour wall-clock run was performed.** The equivalent controlled
  pressure accepted 1200 completed operations and pruned to exactly 1000
  records / 480,000 B; terminal history is bounded by 1000 records or 10 MiB,
  pending journals are excluded, and client queues are bounded at 256 items.
  This is a retention-pressure check, not a claim of a 24-hour run.
- Core memory/CPU is not reported because this environment has no isolated
  Mihomo binary. A fake core would not be a valid resource measurement.
- No live config, production socket, controller, service manager or public
  network was used.

## Reproduce

```bash
cd packages/clashtui
npm run build
node scripts/resource-report.mjs --idle-seconds 300 --warmup-seconds 10 --json
```

`--keep` retains the temporary workspace for inspection. Shorter windows are
useful for smoke checks but do not satisfy the five-minute advisory budget.
