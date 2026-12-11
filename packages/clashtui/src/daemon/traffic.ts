/**
 * Measured throughput for the status snapshot.
 *
 * mihomo reports cumulative byte counters on `/connections`, never a rate, so a
 * rate needs two samples over their real elapsed time. This meter owns that
 * arithmetic, including the two cases that must not become a number:
 *
 *   - a first sample (a rate needs a before and an after),
 *   - a negative delta, which is what a restarted core looks like — the counter
 *     went backwards, that is not negative traffic.
 *
 * Reading on demand means an idle TUI costs nothing; `shouldFetch` keeps a fast
 * poller from dividing by almost zero.
 */

import type { TrafficSnapshot } from './application.js';

export interface TrafficTotals {
  readonly downloadTotal: number;
  readonly uploadTotal: number;
}

interface Sample {
  readonly at: number;
  readonly totals: TrafficTotals;
}

export class TrafficMeter {
  private previous: Sample | null = null;
  private last: TrafficSnapshot | null = null;

  constructor(private readonly minIntervalMs = 750) {}

  /** The last measured snapshot, or `null` before the first sample. */
  current(): TrafficSnapshot | null {
    return this.last;
  }

  /** True when a new controller read would add information. */
  shouldFetch(nowMs: number): boolean {
    return this.previous === null || nowMs - this.previous.at >= this.minIntervalMs;
  }

  /** Account for one controller read; never throws. */
  sample(totals: TrafficTotals, nowMs: number): TrafficSnapshot | null {
    const sampledAt = new Date(nowMs).toISOString();
    if (this.previous === null) {
      this.previous = { at: nowMs, totals };
      this.last = { uploadBps: null, downloadBps: null, sampledAt };
      return this.last;
    }
    const elapsedMs = nowMs - this.previous.at;
    if (elapsedMs <= 0) return this.last;
    const before = this.previous.totals;
    this.previous = { at: nowMs, totals };
    const rate = (now: number, was: number): number | null => {
      const delta = now - was;
      return delta < 0 ? null : delta / (elapsedMs / 1000);
    };
    this.last = {
      uploadBps: rate(totals.uploadTotal, before.uploadTotal),
      downloadBps: rate(totals.downloadTotal, before.downloadTotal),
      sampledAt,
    };
    return this.last;
  }
}
