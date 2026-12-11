/**
 * PTY preview fixture (task 2.5).
 *
 * Renders exactly one fixed-data scenario through real Ink while stdout is a
 * PTY (so `isTTY` is true and the size comes from the terminal). The bytes Ink
 * paints are captured verbatim, then written to `CLASHTUI_PREVIEW_OUT` once the
 * frame stops changing.
 *
 * It never reads the user's configuration and never opens a socket: the only
 * input is the scenario environment below.
 */

import { writeFileSync } from 'node:fs';
import { Writable } from 'node:stream';

import { render } from 'ink';

import { freezeClock, FIXED_NOW, lastSynchronizedFrame, normalizeFrame } from './tui-fixture.mjs';

const env = process.env;
// Two suites share this renderer: the approved English redraw baselines and the
// Chinese daily dashboard previews. The suite chooses the scenario module; the
// frame capture is identical, so a preview cannot be produced by a different
// path than the golden it is compared with.
const suite = env['CLASHTUI_PREVIEW_SUITE'] ?? 'redesign';
// Both scenario modules expose `(page, columns, rows, variant) -> { element }`.
const scenarioElement =
  suite === 'daily'
    ? (await import('./daily-scenarios.mjs')).dailyScenarioElement
    : (await import('./prototype-scenarios.mjs')).scenarioElement;
const page = env['CLASHTUI_PREVIEW_PAGE'] ?? 'overview';
const columns = Number.parseInt(env['CLASHTUI_PREVIEW_COLS'] ?? '120', 10);
const rows = Number.parseInt(env['CLASHTUI_PREVIEW_ROWS'] ?? '36', 10);
const variant = env['CLASHTUI_PREVIEW_VARIANT'] ?? 'normal';
const out = env['CLASHTUI_PREVIEW_OUT'];

if (out === undefined || out === '') {
  process.stderr.write('CLASHTUI_PREVIEW_OUT is required\n');
  process.exit(2);
}

freezeClock(FIXED_NOW);

const chunks = [];
const width = process.stdout.columns ?? columns;
const height = process.stdout.rows ?? rows;

class Tee extends Writable {
  constructor() {
    super();
    this.isTTY = true;
    this.columns = width;
    this.rows = height;
  }

  _write(chunk, encoding, callback) {
    chunks.push(Buffer.from(chunk));
    process.stdout.write(chunk, encoding);
    callback();
  }
}

const stdout = new Tee();
const { element } = scenarioElement(page, width, height, variant);
const instance = render(element, {
  stdout,
  stderr: stdout,
  debug: false,
  exitOnCtrlC: false,
  patchConsole: false,
});

function capture() {
  const raw = Buffer.concat(chunks).toString('utf8');
  return lastSynchronizedFrame(raw);
}

const deadline = Date.now() + 5000;
let previous = null;
let stable = 0;

function poll() {
  const frame = capture();
  if (frame !== '' && frame === previous) {
    stable += 1;
  } else {
    stable = 0;
  }
  previous = frame;
  if (stable >= 3 || Date.now() > deadline) {
    instance.unmount();
    writeFileSync(
      out,
      JSON.stringify({
        raw: frame,
        text: normalizeFrame(frame),
        suite,
        page,
        variant,
        columns: width,
        rows: height,
      }),
    );
    setTimeout(() => {
      process.exit(0);
    }, 10);
    return;
  }
  setTimeout(poll, 30);
}

setTimeout(poll, 60);

process.on('SIGINT', () => {
  instance.unmount();
  process.exit(130);
});
process.on('SIGTERM', () => {
  instance.unmount();
  process.exit(143);
});
