#!/usr/bin/env node
/**
 * Real-PTY preview pipeline (task 2.5).
 *
 * For every fixed-data scenario this script:
 *
 * 1. starts an isolated loopback fake backend (so any accidental request is
 *    recorded and fails the run);
 * 2. runs `test/fixtures/prototype-preview-fixture.mjs` inside a real PTY
 *    (`script`, util-linux) at an exact terminal size, with a frozen clock,
 *    fixed locale and fixed data;
 * 3. captures the same stable Ink frame the tests compare, and writes:
 *      - `.ansi` — the exact bytes Ink painted (SGR and cursor control);
 *      - `.txt`  — the normalized cell grid (must equal the test golden);
 *      - `.svg`  — the same grid converted to vector text;
 *      - `.png`  — rasterized from the SVG (review artifact only);
 * 4. records sizes and hashes in `manifest.json` for traceability.
 *
 * ImageMagick is a *developer* tool: it is not in `package.json` and a missing
 * `convert` fails the run with an explicit message. PNG files are never a
 * cross-machine test oracle — `.txt`/`.ansi` and the golden tests are.
 *
 * Usage:
 *   node scripts/preview-tui.mjs                 # all scenarios
 *   node scripts/preview-tui.mjs --list
 *   node scripts/preview-tui.mjs --only overview-120x36-normal
 *   node scripts/preview-tui.mjs --no-png --out /tmp/previews
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { FixedBackend, isolatedEnv, assertIsolatedEnv } from '../test/fixtures/tui-fixture.mjs';
import { scenarioMatrix as redesignMatrix } from '../test/fixtures/prototype-scenarios.mjs';
import { dailyScenarioMatrix } from '../test/fixtures/daily-scenarios.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(HERE, '..');
const REPO_ROOT = resolve(PACKAGE_ROOT, '../..');
const FIXTURE = join(PACKAGE_ROOT, 'test', 'fixtures', 'prototype-preview-fixture.mjs');
const GOLDEN_DIR = join(PACKAGE_ROOT, 'test', 'fixtures', 'golden');
const SUITES = {
  redesign: {
    matrix: redesignMatrix,
    out: join(REPO_ROOT, 'docs', 'ui-previews', 'redesign-tui-experience'),
    // The approved English baselines were produced with DejaVu Sans Mono; the
    // Chinese daily frames need a font that has CJK glyphs, or the PNG evidence
    // would be a grid of tofu boxes.
    font: 'DejaVu-Sans-Mono',
    svgFont: 'DejaVu Sans Mono, Menlo, Consolas, monospace',
    cellRatio: 0.6,
  },
  daily: {
    matrix: dailyScenarioMatrix,
    out: join(REPO_ROOT, 'docs', 'ui-previews', 'optimize-tui-daily-experience'),
    font: 'Noto-Sans-Mono-CJK-SC',
    svgFont: 'Noto Sans Mono CJK SC, DejaVu Sans Mono, monospace',
    cellRatio: 0.5,
    // ImageMagick's per-run `text` drawing drops repeated spaces when the run
    // mixes CJK and Latin, which shifts every column after the first gap. The
    // SVG we already generate keeps one explicit x per run, so rasterizing it
    // with a real SVG engine is faithful; the PNG is still a review artifact.
    pngRenderer: 'svg',
  },
};

function parseArgs(argv) {
  const options = {
    suite: 'redesign',
    out: null,
    png: true,
    only: null,
    list: false,
    allowGoldenDrift: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--suite') options.suite = argv[(index += 1)] ?? 'redesign';
    else if (arg === '--out') options.out = resolve(argv[(index += 1)] ?? '.');
    else if (arg === '--no-png') options.png = false;
    else if (arg === '--only') options.only = argv[(index += 1)] ?? null;
    else if (arg === '--list') options.list = true;
    else if (arg === '--allow-golden-drift') options.allowGoldenDrift = true;
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write(
        'usage: node scripts/preview-tui.mjs [--suite redesign|daily] [--out DIR] [--only ID] [--no-png] [--list]\n',
      );
      process.exit(0);
    } else {
      process.stderr.write(`unknown argument: ${arg}\n`);
      process.exit(2);
    }
  }
  const suite = SUITES[options.suite];
  if (suite === undefined) {
    process.stderr.write(`unknown suite: ${String(options.suite)}\n`);
    process.exit(2);
  }
  options.out = options.out ?? suite.out;
  return options;
}

function hasImageMagick() {
  const result = spawnSync('convert', ['-version'], { encoding: 'utf8' });
  return result.error === undefined && result.status === 0;
}

function hasPty() {
  const result = spawnSync('script', ['--version'], { encoding: 'utf8' });
  return result.error === undefined && result.status === 0;
}

// --------------------------------------------------------------- ANSI → SVG

const PALETTE = {
  30: '#1e1e1e',
  31: '#cc0000',
  32: '#4e9a06',
  33: '#c4a000',
  34: '#3465a4',
  35: '#75507b',
  36: '#06989a',
  37: '#d3d7cf',
  90: '#555753',
  91: '#ef2929',
  92: '#8ae234',
  93: '#fce94f',
  94: '#729fcf',
  95: '#ad7fa8',
  96: '#34e2e2',
  97: '#eeeeec',
};

const BACKGROUND = '#1c1b22';
const DEFAULT_FG = '#d8d8d8';

function xterm256(index) {
  if (index < 16) return PALETTE[30 + index] ?? DEFAULT_FG;
  if (index >= 232) {
    const level = 8 + (index - 232) * 10;
    const hex = level.toString(16).padStart(2, '0');
    return `#${hex}${hex}${hex}`;
  }
  const value = index - 16;
  const steps = [0, 95, 135, 175, 215, 255];
  const red = steps[Math.floor(value / 36) % 6];
  const green = steps[Math.floor(value / 6) % 6];
  const blue = steps[value % 6];
  return `#${[red, green, blue].map((part) => part.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Split one line into styled runs. Only SGR is interpreted; cursor control was
 * already removed together with the frame boundaries.
 */
function parseRuns(line) {
  const runs = [];
  let state = { fg: null, bg: null, bold: false, dim: false };
  let buffer = '';
  const flush = () => {
    if (buffer !== '') {
      runs.push({ text: buffer, ...state });
      buffer = '';
    }
  };
  const pattern = /\x1b\[([0-9;]*)m/g;
  let cursor = 0;
  for (const match of line.matchAll(pattern)) {
    buffer += line.slice(cursor, match.index);
    cursor = match.index + match[0].length;
    // Close the current run under the state it was painted with, before the
    // codes that follow change it. Without this the whole line collapsed into
    // one run carrying the *last* SGR -- and since Ink closes every styled span
    // with a reset, every run ended up colorless.
    flush();
    const params = (match[1] ?? '').split(';').filter((entry) => entry !== '').map(Number);
    if (params.length === 0) params.push(0);
    for (let index = 0; index < params.length; index += 1) {
      const code = params[index];
      if (code === 0) state = { fg: null, bg: null, bold: false, dim: false };
      else if (code === 1) state.bold = true;
      else if (code === 2) state.dim = true;
      else if (code === 22) state = { ...state, bold: false, dim: false };
      else if (code === 39) state = { ...state, fg: null };
      else if (code === 49) state = { ...state, bg: null };
      else if (PALETTE[code] !== undefined) state = { ...state, fg: PALETTE[code] };
      else if (code >= 40 && code <= 47) state = { ...state, bg: PALETTE[code + 10] ?? null };
      else if (code >= 100 && code <= 107) state = { ...state, bg: PALETTE[code - 10] ?? null };
      else if (code === 38 || code === 48) {
        const target = code === 38 ? 'fg' : 'bg';
        const mode = params[index + 1];
        if (mode === 5) {
          const value = xterm256(params[index + 2] ?? 0);
          state = { ...state, [target]: value };
          index += 2;
        } else if (mode === 2) {
          const [red, green, blue] = [
            params[index + 2] ?? 0,
            params[index + 3] ?? 0,
            params[index + 4] ?? 0,
          ];
          state = {
            ...state,
            [target]: `#${[red, green, blue].map((part) => part.toString(16).padStart(2, '0')).join('')}`,
          };
          index += 4;
        }
      }
    }
  }
  buffer += line.slice(cursor);
  flush();
  return runs;
}

function escapeXml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function displayWidth(text) {
  let width = 0;
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    width +=
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0x1f300 && code <= 0x1f64f)
        ? 2
        : 1;
  }
  return width;
}

/**
 * Turn the captured ANSI frame into a rectangular cell grid of styled runs.
 * Positions are tracked in terminal cells so a wide character advances two.
 */
function ansiToRows(raw, rows) {
  const cleaned = raw
    .replace(/\x1b\[[?]?[0-9;]*[A-Za-z]/g, (sequence) => (sequence.endsWith('m') ? sequence : ''))
    .replace(/\x1b\][^\x07]*\x07/g, '');
  const lines = cleaned.split('\n').slice(0, rows);
  return lines.map((line) => {
    const runs = [];
    let column = 0;
    for (const run of parseRuns(line)) {
      const width = displayWidth(run.text);
      if (width === 0) continue;
      runs.push({ ...run, column, width });
      column += width;
    }
    return { runs, width: column };
  });
}

function ansiToSvg(raw, { columns, rows, title, fontFamily, cellRatio }) {
  const parsed = ansiToRows(raw, rows);
  const fontSize = 16;
  const cellWidth = fontSize * cellRatio;
  const lineHeight = fontSize * 1.25;
  const pad = 12;
  const widest = Math.max(columns, ...parsed.map((line) => line.width), 1);
  const width = widest * cellWidth + pad * 2;
  const height = parsed.length * lineHeight + pad * 2;
  const body = [];
  parsed.forEach((line, index) => {
    line.runs.forEach((run) => {
      const x = pad + run.column * cellWidth;
      const y = pad + (index + 0.8) * lineHeight;
      const attributes = [
        `fill="${run.fg ?? DEFAULT_FG}"`,
        run.bold ? 'font-weight="bold"' : '',
        run.dim ? 'opacity="0.65"' : '',
      ].filter((entry) => entry !== '');
      body.push(
        `    <text x="${x.toFixed(1)}" y="${y.toFixed(1)}" xml:space="preserve" ${attributes.join(' ')}>${escapeXml(run.text)}</text>`,
      );
    });
  });
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${String(Math.round(width))}" height="${String(Math.round(height))}" viewBox="0 0 ${String(Math.round(width))} ${String(Math.round(height))}">`,
    `  <title>${escapeXml(title)}</title>`,
    `  <rect width="100%" height="100%" fill="${BACKGROUND}"/>`,
    `  <g font-family="${escapeXml(fontFamily)}" font-size="${String(fontSize)}" fill="${DEFAULT_FG}">`,
    ...body,
    '  </g>',
    '</svg>',
    '',
  ].join('\n');
}

function drawEscape(text) {
  return text.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/**
 * Rasterize the same cell grid with ImageMagick's text drawing, which uses the
 * real monospace font per run. The SVG renderer is not used for PNG because its
 * internal renderer drops box-drawing glyphs on some builds.
 */
function ansiToPngArgs(raw, { rows, columns, font, cellRatio }) {
  const parsed = ansiToRows(raw, rows);
  const pointSize = 16;
  const cellWidth = pointSize * cellRatio;
  const lineHeight = pointSize * 1.25;
  const pad = 12;
  const widest = Math.max(columns, ...parsed.map((line) => line.width), 1);
  const width = Math.round(widest * cellWidth + pad * 2);
  const height = Math.round(parsed.length * lineHeight + pad * 2);
  const args = [
    '-size',
    `${String(width)}x${String(height)}`,
    'xc:' + BACKGROUND,
    '-font',
    font,
    '-pointsize',
    String(pointSize),
  ];
  parsed.forEach((line, index) => {
    const baseline = Math.round(pad + index * lineHeight + pointSize);
    for (const run of line.runs) {
      const x = Math.round(pad + run.column * cellWidth);
      if (run.bg !== null) {
        args.push(
          '-fill',
          run.bg,
          '-draw',
          `rectangle ${String(x)},${String(baseline - pointSize)} ${String(x + Math.round(run.width * cellWidth))},${String(baseline + 2)}`,
        );
      }
      args.push(
        '-fill',
        run.fg ?? DEFAULT_FG,
        '-draw',
        `text ${String(x)},${String(baseline)} '${drawEscape(run.text)}'`,
      );
    }
  });
  return { args, width, height };
}

/**
 * Rasterize a generated SVG with a real SVG engine.
 *
 * ImageMagick's `-draw text` collapses repeated spaces in runs that mix CJK and
 * Latin, which shifts every column after the first gap; its internal SVG
 * renderer drops box-drawing glyphs. `rsvg-convert` is preferred and headless
 * Chromium is the fallback; both are developer tools and a missing one fails
 * the run with an explicit message.
 */
function svgRasterizer() {
  const rsvg = spawnSync('rsvg-convert', ['--version'], { encoding: 'utf8' });
  if (rsvg.error === undefined && rsvg.status === 0) return 'rsvg-convert';
  const candidates = [
    process.env['CLASHTUI_CHROMIUM'],
    'chromium',
    'chromium-browser',
    'google-chrome',
    process.env['HOME'] === undefined ? undefined : join(process.env['HOME'], '.local/bin/chromium'),
  ].filter((entry) => entry !== undefined);
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['--version'], { encoding: 'utf8' });
    if (probe.error === undefined && probe.status === 0) return candidate;
  }
  return null;
}

function svgSize(svg) {
  const width = /<svg[^>]*\swidth="([0-9.]+)"/.exec(svg);
  const height = /<svg[^>]*\sheight="([0-9.]+)"/.exec(svg);
  return {
    width: Math.round(Number(width?.[1] ?? 0)),
    height: Math.round(Number(height?.[1] ?? 0)),
  };
}

function rasterizeSvg(runner, svgPath, pngPath, svg) {
  if (runner === 'rsvg-convert') {
    return spawnSync(runner, ['-o', pngPath, svgPath], { encoding: 'utf8' });
  }
  const size = svgSize(svg);
  return spawnSync(
    runner,
    [
      '--headless',
      '--disable-gpu',
      '--no-sandbox',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      `--screenshot=${pngPath}`,
      `--window-size=${String(size.width)},${String(size.height)}`,
      `file://${svgPath}`,
    ],
    { encoding: 'utf8', timeout: 60_000 },
  );
}

// ------------------------------------------------------------------- runner

function runScenario(scenario, outDir, backendUrl, options) {
  const tmp = join(outDir, `.${scenario.id}.json`);
  const env = isolatedEnv({
    TERM: 'xterm-256color',
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    TZ: 'UTC',
    CLASHTUI_PREVIEW_SUITE: options.suite,
    CLASHTUI_PREVIEW_PAGE: scenario.page,
    CLASHTUI_PREVIEW_COLS: String(scenario.columns),
    CLASHTUI_PREVIEW_ROWS: String(scenario.rows),
    CLASHTUI_PREVIEW_VARIANT: scenario.variant,
    CLASHTUI_PREVIEW_OUT: tmp,
    // If a preview ever grows a client, it must point at the recording fake.
    CLASHTUI_PREVIEW_API: backendUrl,
  });
  assertIsolatedEnv(env, 'preview');
  const command = `stty cols ${String(scenario.columns)} rows ${String(scenario.rows)}; exec ${process.execPath} ${JSON.stringify(FIXTURE)}`;
  const run = spawnSync('script', ['-qec', command, '/dev/null'], {
    cwd: PACKAGE_ROOT,
    env,
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (run.status !== 0) {
    throw new Error(
      `preview ${scenario.id} failed (status ${String(run.status)}): ${run.stderr ?? run.error?.message ?? ''}`,
    );
  }
  if (!existsSync(tmp)) {
    throw new Error(`preview ${scenario.id} produced no frame (${run.stderr ?? ''})`);
  }
  const capture = JSON.parse(readFileSync(tmp, 'utf8'));
  rmSync(tmp, { force: true });
  return capture;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const scenarios = SUITES[options.suite].matrix().filter(
    (scenario) => options.only === null || scenario.id === options.only,
  );
  if (options.list) {
    for (const scenario of scenarios) process.stdout.write(`${scenario.id}\n`);
    return;
  }
  if (scenarios.length === 0) {
    process.stderr.write(`no scenario matches ${String(options.only)}\n`);
    process.exit(2);
  }
  if (!hasPty()) {
    process.stderr.write('preview: `script` (util-linux) is required to allocate a PTY\n');
    process.exit(2);
  }
  if (options.png && !hasImageMagick()) {
    process.stderr.write(
      'preview: ImageMagick `convert` is required for PNG output.\n' +
        'Install it (apt install imagemagick) or pass --no-png; it is a developer tool and never an npm dependency.\n',
    );
    process.exit(2);
  }
  if (!existsSync(join(PACKAGE_ROOT, 'dist', 'index.js'))) {
    process.stderr.write('preview: dist/ is missing; run `npm run build` first\n');
    process.exit(2);
  }

  const rasterizer = SUITES[options.suite].pngRenderer === 'svg' ? svgRasterizer() : null;
  if (options.png && SUITES[options.suite].pngRenderer === 'svg' && rasterizer === null) {
    process.stderr.write(
      'preview: this suite rasterizes its SVG with `rsvg-convert` or headless Chromium.\n' +
        'Install librsvg2-bin (apt install librsvg2-bin) or set CLASHTUI_CHROMIUM to a browser binary.\n' +
        'Neither is an npm dependency; they are only needed to regenerate review PNGs.\n',
    );
    process.exit(2);
  }

  mkdirSync(options.out, { recursive: true });
  const backend = await FixedBackend.start();
  const manifest = [];
  let failures = 0;
  try {
    for (const scenario of scenarios) {
      const capture = runScenario(scenario, options.out, backend.url, options);

      // The emitted frame must be the frame the golden test compares.
      let golden = null;
      try {
        golden = readFileSync(join(GOLDEN_DIR, `${scenario.id}.txt`), 'utf8').replace(/\n$/, '');
      } catch {
        golden = null;
      }
      if (golden === null) {
        process.stderr.write(`warn: ${scenario.id} has no golden; run the prototype test first\n`);
      } else if (capture.text !== golden && !options.allowGoldenDrift) {
        failures += 1;
        process.stderr.write(
          `fail: ${scenario.id} differs from its golden (${join(GOLDEN_DIR, `${scenario.id}.txt`)})\n`,
        );
        continue;
      }

      const base = join(options.out, scenario.id);
      writeFileSync(`${base}.ansi`, capture.raw);
      writeFileSync(`${base}.txt`, `${capture.text}\n`);
      const svg = ansiToSvg(capture.raw, {
        columns: scenario.columns,
        rows: scenario.rows,
        title: `${scenario.page} ${String(scenario.columns)}×${String(scenario.rows)} ${scenario.variant}`,
        fontFamily: SUITES[options.suite].svgFont,
        cellRatio: SUITES[options.suite].cellRatio,
      });
      writeFileSync(`${base}.svg`, svg);
      if (options.png) {
        const suiteOptions = SUITES[options.suite];
        const converted =
          suiteOptions.pngRenderer === 'svg'
            ? rasterizeSvg(rasterizer, `${base}.svg`, `${base}.png`, svg)
            : spawnSync(
                'convert',
                ansiToPngArgs(capture.raw, {
                  rows: scenario.rows,
                  columns: scenario.columns,
                  font: suiteOptions.font,
                  cellRatio: suiteOptions.cellRatio,
                }).args,
                { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
              );
        if (converted.status !== 0) {
          failures += 1;
          process.stderr.write(
            `fail: ${scenario.id} PNG conversion failed: ${converted.stderr ?? ''}\n`,
          );
          continue;
        }
      }
      const text = readFileSync(`${base}.txt`);
      manifest.push({
        id: scenario.id,
        page: scenario.page,
        columns: scenario.columns,
        rows: scenario.rows,
        variant: scenario.variant,
        textBytes: text.byteLength,
        textSha256: createHash('sha256').update(text).digest('hex'),
        ansiBytes: statSync(`${base}.ansi`).size,
        svgBytes: statSync(`${base}.svg`).size,
        pngBytes: options.png ? statSync(`${base}.png`).size : null,
      });
      process.stdout.write(`wrote ${scenario.id}\n`);
    }

    // The preview run must not have produced a single backend request.
    if (backend.requests.length !== 0) {
      failures += 1;
      process.stderr.write(
        `fail: preview run made ${String(backend.requests.length)} backend request(s): ${backend.recorder.paths().join(', ')}\n`,
      );
    }
    writeFileSync(
      join(options.out, 'manifest.json'),
      `${JSON.stringify(
        {
          suite: options.suite,
          generatedFrom:
            options.suite === 'daily'
              ? 'test/fixtures/daily-scenarios.mjs'
              : 'test/fixtures/prototype-scenarios.mjs',
          fixedNow: '2026-11-30T12:00:00.000Z',
          terminal: 'TERM=xterm-256color LANG=C.UTF-8 TZ=UTC',
          font: SUITES[options.suite].font,
          cellRatio: SUITES[options.suite].cellRatio,
          backendRequests: backend.requests.length,
          png: options.png,
          previews: manifest,
        },
        null,
        2,
      )}\n`,
    );
  } finally {
    await backend.stop();
  }
  if (failures > 0) {
    process.stderr.write(`${String(failures)} preview(s) failed\n`);
    process.exit(1);
  }
  process.stdout.write(`${String(manifest.length)} preview(s) written to ${options.out}\n`);
}

await main();
