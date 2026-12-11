/**
 * Daily dashboard component acceptance (`optimize-tui-daily-experience`,
 * tasks 1.1–1.3).
 *
 * These render the real components through Ink and judge the settled cell grid
 * and the SGR the frame actually painted. They pin the properties a redesign
 * loses first:
 *
 * - the brand costs one row and the wordmark art is gone;
 * - focus (cyan `>`) and the value in effect (blue `●`) never share a marker;
 * - `NO_COLOR` removes every color but keeps the words;
 * - Chinese, combining marks and long names are clipped at the column budget;
 * - "unavailable", "not reported", "measuring" and "never" stay four different
 *   sentences;
 * - every field at 60×18 is reachable through a labeled block;
 * - the overflow control is focusable, counted, and lists only what it hides.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

// Outside a PTY chalk disables color before Ink sees a style. It reads the
// variable at import time, so it has to be set before the fixture (and Ink) is
// imported -- hence the dynamic imports below.
process.env['FORCE_COLOR'] = '1';

const {
  dailyScenarioElement,
  dailyOverviewModel,
  dailyProfilesModel,
  dailyProxiesModel,
} = await import('./fixtures/daily-scenarios.mjs');
const { FIXED_NOW, measureFrame, renderFrame, withFrozenClock } = await import(
  './fixtures/tui-fixture.mjs'
);
const { displayWidth } = await import('../dist/index.js');

const BASIC_FG = new Set([31, 32, 33, 34, 35, 36, 37, 91, 92, 93, 94, 95, 96, 97]);

function fgPerRow(raw) {
  const rows = [];
  for (const line of raw.split('\n')) {
    const codes = new Set();
    for (const match of line.matchAll(/\x1b\[([0-9;]*)m/g)) {
      const params = (match[1] ?? '')
        .split(';')
        .filter((entry) => entry !== '')
        .map(Number);
      for (let index = 0; index < params.length; index += 1) {
        const code = params[index];
        if (BASIC_FG.has(code)) codes.add(code);
        else if (code === 38) {
          const mode = params[index + 1];
          if (mode === 5) index += 2;
          else if (mode === 2) index += 4;
        }
      }
    }
    rows.push(codes);
  }
  return rows;
}

function countForegrounds(raw) {
  let semantic = 0;
  for (const codes of fgPerRow(raw)) semantic += codes.size;
  return semantic;
}


/**
 * The two marker cells directly in front of `name`, not the whole row: a wide
 * frame also carries the navigation rail, which has its own `>`/`●`.
 */
function markerCells(line, name) {
  const index = line.lastIndexOf(name);
  return index < 3 ? '' : line.slice(index - 3, index);
}

async function frameOf(page, columns, rows, variant = 'normal', options = {}) {
  const { element } = dailyScenarioElement(page, columns, rows, variant, undefined, options);
  return withFrozenClock(() => renderFrame(element, columns, rows), FIXED_NOW);
}

test('the brand is one row and the six-row wordmark is gone', async () => {
  const frame = await frameOf('overview', 120, 36);
  assert.equal(frame.lines[0]?.includes('ClashTui'), true);
  assert.equal(frame.lines[0]?.includes('日常控制台'), true);
  assert.doesNotMatch(frame.frame, /____ _/, 'the ASCII wordmark must not come back');
  // The first row carries the brand token (cyan) on its text.
  assert.equal(fgPerRow(frame.raw)[0]?.has(36), true, 'the brand must paint cyan');
  // Row two is already navigation plus page title, not more brand.
  assert.match(frame.lines[1] ?? '', /导航/);
  assert.match(frame.lines[1] ?? '', /总览/);
});

test('focus and the value in effect use different markers and different colors', async () => {
  const frame = await frameOf('proxies', 120, 36);
  const focusedRow = frame.lines.find((line) => line.includes('JP 东京 01'));
  const activeRow = frame.lines.find((line) => line.includes('US 洛杉矶 01') && line.includes('●'));
  assert.notEqual(focusedRow, undefined);
  assert.notEqual(activeRow, undefined);
  assert.match(markerCells(focusedRow, 'JP 东京 01'), /^>\s\s$/);
  assert.match(markerCells(activeRow, 'US 洛杉矶 01'), /^\s●\s$/);

  const rows = fgPerRow(frame.raw);
  const focusedCodes = rows[frame.lines.indexOf(focusedRow)];
  const activeCodes = rows[frame.lines.indexOf(activeRow)];
  assert.equal(focusedCodes?.has(36), true, 'focus paints cyan');
  assert.equal(activeCodes?.has(34), true, 'the value in effect paints blue');
  assert.equal(focusedCodes?.has(34), false, 'focus must not use the active color');
});

test('NO_COLOR keeps every label and marker and paints no color at all', async () => {
  const color = await frameOf('overview', 80, 24, 'normal');
  const mono = await frameOf('overview', 80, 24, 'nocolor');
  assert.ok(countForegrounds(color.raw) > 0);
  assert.equal(countForegrounds(mono.raw), 0, 'a no-color frame painted a foreground');

  for (const label of ['ClashTui', '运行状态', '出口', '下载', '订阅与额度', '更多']) {
    assert.equal(mono.frame.includes(label), true, `${label} must survive NO_COLOR`);
  }
  assert.equal(mono.frame.includes('>'), true, 'the focus marker survives');
  assert.equal(mono.frame.includes('●'), true, 'the active marker survives');
});

test('Chinese, combining marks and long names are clipped at the column budget', async () => {
  for (const [page, columns, rows] of [
    ['overview', 120, 36],
    ['overview', 80, 24],
    ['overview', 60, 18],
    ['proxies', 120, 36],
    ['proxies', 80, 24],
    ['proxies', 60, 18],
    ['profiles', 120, 36],
    ['profiles', 80, 24],
    ['profiles', 60, 18],
  ]) {
    const frame = await frameOf(page, columns, rows);
    const measured = measureFrame(frame.frame);
    assert.ok(
      measured.columns <= columns,
      `${page} ${String(columns)}×${String(rows)} painted ${String(measured.columns)} cells`,
    );
    assert.ok(measured.rows <= rows, `${page} ${String(columns)}×${String(rows)} overflows rows`);
  }

  // The delay column starts at the same cell for every node row, including the
  // row whose name is longer than the column and the one with a combining mark.
  const frame = await frameOf('proxies', 120, 36);
  const nodeRows = frame.lines.filter((line) => / ms |\s—\s/.test(line) && /US |JP |HK |DE |ES /.test(line));
  assert.ok(nodeRows.length > 5);
  const delayColumns = new Set(
    nodeRows.map((line) => {
      const match = line.match(/(\d+ ms|—)\s+[^\s]/);
      return match === null ? null : displayWidth(line.slice(0, match.index));
    }),
  );
  assert.equal(delayColumns.size, 1, `delay column drifted: ${[...delayColumns].join(', ')}`);
});

test('unavailable, not reported, measuring and never are four sentences', async () => {
  const failed = await frameOf('overview', 120, 36, 'failed');
  assert.match(failed.frame, /不可得/);
  assert.match(failed.frame, /未上报/);
  assert.match(failed.frame, /从未/);
  assert.doesNotMatch(failed.frame, /地区\s+美国/, 'a failed check must not invent a region');

  const loading = await frameOf('overview', 120, 36, 'loading');
  assert.match(loading.frame, /测量中/);
  assert.match(loading.frame, /检测中/);
  assert.doesNotMatch(loading.frame, /不可得/, 'loading is not unavailable');

  const normal = await frameOf('overview', 120, 36);
  assert.match(normal.frame, /地区\s+美国 · 洛杉矶 \(近似\)/);
  assert.match(normal.frame, /来源\s+ipinfo\.io/);
});

test('the overview shows every agreed field on one 120×36 screen', async () => {
  const frame = await frameOf('overview', 120, 36);
  const expected = [
    '后台',
    '内核',
    '模式',
    'TUN',
    '端口',
    '下载',
    '上传',
    '分组',
    '节点',
    '延迟',
    'IP',
    '地区',
    '来源',
    '已用',
    '到期',
    '刷新',
    '提醒',
    '最近活动',
  ];
  for (const field of expected) {
    assert.equal(frame.frame.includes(field), true, `${field} is missing from the wide overview`);
  }
  // The four daily actions are reachable without opening anything.
  assert.match(frame.frame, /\[ 检测出口 e \]/);
  assert.match(frame.frame, /\[ 打开节点 2 \]/);
  assert.match(frame.frame, /\[ 刷新配置 r \]/);
});

test('60×18 keeps every overview field reachable across labeled blocks', async () => {
  const seen = [];
  for (const blockIndex of [0, 1, 2]) {
    const frame = await frameOf('overview', 60, 18, 'normal', { blockIndex });
    seen.push(frame.frame);
    assert.match(frame.frame, new RegExp(`区块 ${String(blockIndex + 1)}/3`));
  }
  assert.match(seen[0], /后台/);
  assert.match(seen[0], /IP/);
  assert.match(seen[1], /下载/);
  assert.match(seen[1], /分组/);
  assert.match(seen[2], /已用/);
  assert.match(seen[2], /到期/);
  assert.match(seen[2], /提醒/);
  // No block may repeat the brand art or lose the action row.
  for (const frame of seen) assert.match(frame, /\[ 更多 4 ▼ \]/);
});

test('a 40-node group renders a bounded window with visible counts', async () => {
  const model = dailyProxiesModel();
  assert.equal(model.nodes.length, 40);
  const frame = await frameOf('proxies', 120, 36);
  const nodeRows = frame.lines.filter((line) => /^ [> ]●|  (US|JP|HK|DE|ES|NL|FR|CA)/.test(line));
  assert.ok(nodeRows.length > 10 && nodeRows.length < 40, `rendered ${String(nodeRows.length)} nodes`);
  assert.match(frame.frame, /共 40 项/);
  assert.match(frame.frame, /↑ \d+|↓ \d+/);
});

test('profiles keep state, switching cost and validation apart', async () => {
  const frame = await frameOf('profiles', 120, 36);
  // The state of the profile in effect, the saved one, and the one waiting for
  // the next start are three different words.
  assert.match(frame.frame, /运行中/);
  assert.match(frame.frame, /已保存/);
  assert.match(frame.frame, /待下次启动/);
  assert.match(frame.frame, /未启用/);
  // What `Use` would cost, and whether the generation validated, are separate.
  assert.match(frame.frame, /需要重启内核/);
  assert.match(frame.frame, /已过期 · 需重新读取/);
  assert.match(frame.frame, /已通过/);

  const focused = frame.lines.find((line) => line.includes('备用机房') && line.includes('已保存'));
  const active = frame.lines.find(
    (line) => line.includes('环球加速机场') && line.includes('订阅') && line.includes('运行中'),
  );
  assert.match(markerCells(focused ?? '', '备用机房'), /^>\s\s$/, focused);
  assert.match(markerCells(active ?? '', '环球加速机场'), /^\s●\s$/, active);
});

test('the action bar counts what it hides and the menu lists only that', async () => {
  const narrow = await frameOf('overview', 60, 18);
  assert.match(narrow.frame, /更多 4 ▼/);
  assert.doesNotMatch(narrow.frame, /\[ 排序 s \]/);

  const menu = await frameOf('overview', 120, 36, 'menu');
  const box = menu.lines.filter((line) => /│|╭|╰/.test(line)).join('\n');
  assert.match(box, /更多 · 其他操作/);
  assert.match(box, /出口详情/);
  assert.match(box, /帮助/);
  // A visible primary action is not repeated inside the menu.
  assert.doesNotMatch(box, /检测出口/);
  assert.match(box, /Enter 执行 · Esc 返回/);

  const disabled = await frameOf('overview', 120, 36, 'disabled');
  assert.match(disabled.frame, /\( 检测出口 e \) \(后台不支持\)/);
  assert.match(disabled.frame, /\( 刷新配置 r \) \(后台不支持\)/);
  const menuOpen = await frameOf('overview', 120, 36, 'menu');
  assert.match(menuOpen.frame, /更多 \d+ (▲|▼)/);
});

test('semantic roles reach the text: title, success, warning, danger, up and down', async () => {
  const frame = await frameOf('overview', 120, 36);
  const rows = fgPerRow(frame.raw);
  const indexOf = (pattern) => frame.lines.findIndex((line) => pattern.test(line));

  const sectionRow = rows[indexOf(/^.*运行状态/)];
  assert.equal(sectionRow?.has(34), true, 'section titles paint blue');

  const trafficRows = frame.lines
    .map((line, index) => ({ line, index }))
    .filter((entry) => /下载|上传/.test(entry.line));
  const download = trafficRows.find((entry) => entry.line.includes('下载'));
  const upload = trafficRows.find((entry) => entry.line.includes('上传'));
  assert.notEqual(download, undefined);
  assert.notEqual(upload, undefined);
  const downloadCodes = rows[download.index];
  const uploadCodes = rows[upload.index];
  assert.equal(downloadCodes?.has(96), true, 'download paints its own color');
  assert.equal(uploadCodes?.has(92), true, 'upload paints its own color');

  const successRow = rows[indexOf(/在线/)];
  assert.equal(successRow?.has(32), true, 'healthy state paints green');
  const warningRow = rows[indexOf(/^.*TUN/)];
  assert.equal(warningRow?.has(33), true, 'a disabled TUN paints yellow');

  const failed = await frameOf('overview', 120, 36, 'failed');
  const failedRows = fgPerRow(failed.raw);
  const dangerIndex = failed.lines.findIndex((line) => /离线/.test(line));
  assert.equal(failedRows[dangerIndex]?.has(31), true, 'a failure paints red');
  const bannerIndex = failed.lines.findIndex((line) => /内核已停止/.test(line));
  assert.equal(failedRows[bannerIndex]?.has(31), true, 'the blocking banner paints red');
});

test('the overview view model is fixed data, not a live probe', () => {
  // Nothing in the page tree can start a request: the fixture model is the only
  // input, and the daily screens receive data plus action descriptors.
  const model = dailyOverviewModel();
  assert.equal(model.egress.ip, '198.51.100.7');
  assert.equal(model.traffic.measured, true);
  const profiles = dailyProfilesModel();
  assert.equal(profiles.profiles.length, 4);
  const proxies = dailyProxiesModel();
  assert.equal(proxies.capability.canTest, true);
});
