import assert from 'node:assert/strict';
import test from 'node:test';

import { parseChecksPassedSummary } from '../scripts/acceptance-pty-summary.mjs';

test('installed TUI acceptance accepts any complete passing check count', () => {
  assert.equal(parseChecksPassedSummary('PASS one\n40/40 checks passed\n'), '40/40');
});

test('installed TUI acceptance rejects failures and missing or ambiguous summaries', () => {
  assert.throws(() => parseChecksPassedSummary('39/40 checks passed'), /39\/40/);
  assert.throws(() => parseChecksPassedSummary('no summary'), /no unique/);
  assert.throws(() => parseChecksPassedSummary('40/40 checks passed\n40/40 checks passed'), /no unique/);
});
