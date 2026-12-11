/**
 * Explicit OSC 52 copy and bounded details (task 4.6).
 *
 * The adapter is only reachable from a user action, writes at most one bounded
 * sequence, never claims success (terminals do not acknowledge OSC 52), and
 * never fires in a non-TTY test process.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  OSC52_MAX_BYTES,
  copyToTerminal,
  detailsModel,
  osc52Payload,
  osc52Sequence,
} from '../dist/index.js';

test('the sequence is base64 of UTF-8 and carries no extra text', () => {
  const encoded = osc52Sequence('hello');
  assert.notEqual(encoded, null);
  assert.equal(encoded.sequence, '\u001b]52;c;aGVsbG8=\u0007');
  const wide = osc52Payload('策略组');
  assert.equal(Buffer.from(wide.payload, 'base64').toString('utf8'), '策略组');
  assert.equal(wide.bytes, Buffer.byteLength('策略组', 'utf8'));
});

test('the payload is bounded and nothing is truncated silently', () => {
  const big = 'x'.repeat(OSC52_MAX_BYTES + 1);
  assert.equal(osc52Sequence(big), null);
  const written = [];
  const result = copyToTerminal(big, {
    write: (sequence) => written.push(sequence),
    isTty: true,
  });
  assert.equal(result.outcome, 'too_large');
  assert.equal(written.length, 0, 'an oversized payload is not written');
  assert.match(result.message, /copy is limited/);

  const exact = 'x'.repeat(OSC52_MAX_BYTES);
  assert.notEqual(osc52Sequence(exact), null);
});

test('a non-TTY never receives an escape sequence', () => {
  const written = [];
  const result = copyToTerminal('secret diagnostics', {
    write: (sequence) => written.push(sequence),
    isTty: false,
  });
  assert.equal(result.outcome, 'unavailable');
  assert.equal(written.length, 0);
});

test('a copy is reported as unknown, never as confirmed success', () => {
  const written = [];
  const result = copyToTerminal('line one\nline two', {
    write: (sequence) => written.push(sequence),
    isTty: true,
  });
  assert.equal(result.outcome, 'unknown');
  assert.equal(written.length, 1, 'exactly one write');
  assert.match(result.message, /does not confirm/);
  assert.equal(result.bytes, Buffer.byteLength('line one\nline two'));
});

test('details keep a bounded body and mark sensitivity', () => {
  const model = detailsModel({
    title: 'Operation op_1',
    text: Array.from({ length: 300 }, (_value, index) => `line ${String(index)}`).join('\n'),
    sensitive: true,
    maxLines: 200,
  });
  assert.equal(model.lines.length, 200);
  assert.equal(model.truncatedFrom, 300);
  assert.equal(model.sensitive, true);

  const plain = detailsModel({ title: 'ok', text: 'one\ntwo' });
  assert.equal(plain.lines.length, 2);
  assert.equal(plain.truncatedFrom, null);
  assert.equal(plain.sensitive, false);
});
