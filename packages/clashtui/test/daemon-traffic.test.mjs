/**
 * Measured traffic for the status snapshot.
 *
 * mihomo reports cumulative counters, so the daemon derives a rate from two
 * samples. The cases that must stay non-numbers — a first sample and a counter
 * that went backwards after a core restart — are the ones that used to surface
 * as a confidently wrong "0" or as `unknown`.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TrafficMeter } from '../dist/daemon/traffic.js';

const T0 = Date.parse('2026-12-01T12:00:00.000Z');

test('the first sample reports no rate yet, because there is no delta', () => {
  const meter = new TrafficMeter();
  const first = meter.sample({ downloadTotal: 1_000, uploadTotal: 100 }, T0);
  assert.deepEqual(first, {
    uploadBps: null,
    downloadBps: null,
    sampledAt: '2026-12-01T12:00:00.000Z',
  });
});

test('a second sample divides real byte growth by real elapsed time', () => {
  const meter = new TrafficMeter();
  meter.sample({ downloadTotal: 1_000, uploadTotal: 100 }, T0);
  const second = meter.sample(
    { downloadTotal: 126_000, uploadTotal: 10_100 },
    T0 + 2_000,
  );
  // 125 000 bytes over 2 s = 62 500 B/s; 10 000 bytes over 2 s = 5 000 B/s.
  assert.equal(second.downloadBps, 62_500);
  assert.equal(second.uploadBps, 5_000);
});

test('a restarted core zeroes the counters and yields no rate, not negative traffic', () => {
  const meter = new TrafficMeter();
  meter.sample({ downloadTotal: 5_000_000, uploadTotal: 400_000 }, T0);
  const afterRestart = meter.sample(
    { downloadTotal: 20_000, uploadTotal: 1_000 },
    T0 + 2_000,
  );
  assert.equal(afterRestart.downloadBps, null);
  assert.equal(afterRestart.uploadBps, null);
});

test('a poller faster than the interval reuses the last measurement', () => {
  const meter = new TrafficMeter(750);
  assert.equal(meter.shouldFetch(T0), true);
  meter.sample({ downloadTotal: 0, uploadTotal: 0 }, T0);
  assert.equal(meter.shouldFetch(T0 + 100), false, 'a 100 ms gap cannot give a rate');
  assert.equal(meter.current()?.downloadBps, null);
  assert.equal(meter.shouldFetch(T0 + 800), true);
});

test('an unchanged counter reports zero, which is a measurement', () => {
  const meter = new TrafficMeter();
  meter.sample({ downloadTotal: 9_000, uploadTotal: 900 }, T0);
  const idle = meter.sample({ downloadTotal: 9_000, uploadTotal: 900 }, T0 + 1_000);
  assert.equal(idle.downloadBps, 0);
  assert.equal(idle.uploadBps, 0);
});
