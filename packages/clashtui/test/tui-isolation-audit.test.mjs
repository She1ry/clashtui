/**
 * Isolation audit for the visual/PTY fixtures (task 7.4).
 *
 * The suite must fail loudly if a TUI test could reach a real instance, the
 * production config tree, a real controller or the public network. The audit
 * combines static rules over the test sources with behaviour assertions on the
 * isolation helpers themselves.
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { assertIsolatedEnv } from './fixtures/tui-fixture.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const TEST_ROOT = HERE;

function sources(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const path = `${dir}${entry}`;
    const stat = statSync(path);
    if (stat.isDirectory()) {
      if (entry === 'node_modules' || entry === 'golden') continue;
      out.push(...sources(`${path}/`));
    } else if (/\.(mjs|py)$/.test(entry)) {
      out.push(path);
    }
  }
  return out;
}

const relative = (path) => path.slice(TEST_ROOT.length);
const TUI_TESTS = sources(TEST_ROOT).filter((path) =>
  /(^|\/)(tui|frame|pty|preview|prototype)[^/]*\.(mjs|py)$/i.test(relative(path)),
);

test('the audit covers the TUI suites', () => {
  assert.equal(TUI_TESTS.length >= 10, true, TUI_TESTS.join('\n'));
  assert.equal(
    TUI_TESTS.some((path) => path.endsWith('tui-production.test.mjs')),
    true,
  );
  assert.equal(TUI_TESTS.some((path) => path.endsWith('tui-pty.py')), true);
});

test('no TUI fixture opens a socket, a controller or a real instance', () => {
  const fixture = readFileSync(`${HERE}fixtures/tui-fixture.mjs`, 'utf8');
  const pty = readFileSync(`${HERE}fixtures/app-pty-fixture.mjs`, 'utf8');
  // The shared fixture may run a loopback HTTP server only; the PTY fixture is
  // in-process and must not open any socket at all.
  for (const forbidden of [
    /https?\.request/,
    /ControllerClient/,
    /new IpcClient/,
    /production\.js/,
    /server\.listen\((?!0, '127\.0\.0\.1')/,
  ]) {
    assert.doesNotMatch(fixture, forbidden, `tui-fixture: ${String(forbidden)}`);
  }
  for (const forbidden of [
    /node:(net|http|https)/,
    /createServer/,
    /ControllerClient/,
    /new IpcClient/,
    /production\.js/,
    /https?:\/\//,
  ]) {
    assert.doesNotMatch(pty, forbidden, `app-pty-fixture: ${String(forbidden)}`);
  }
  assert.match(fixture, /assertIsolatedEnv/);
  assert.match(fixture, /listen\(0, '127\.0\.0\.1'/);
});

test('the isolation guard rejects production paths, sockets and proxies', () => {
  for (const env of [
    { CLASHTUI_INSTANCE: '/home/testuser/.config/clashtui-v2' },
    { CLASHTUI_CONFIG_DIR: '/home/testuser/.config/clashtui' },
    { CLASHTUI_CONTROL_SOCKET: '/run/user/1000/clashtui/control.sock' },
    { HTTPS_PROXY: 'http://127.0.0.1:7890' },
    { ALL_PROXY: 'socks5://10.0.0.1:1080' },
    { NO_PROXY: '*', HTTP_PROXY: 'http://example.com:80' },
  ]) {
    assert.throws(() => assertIsolatedEnv(env), /must not be set|not isolated/, JSON.stringify(env));
  }
  // A clean environment with unrelated toolchain variables passes.
  assert.doesNotThrow(() =>
    assertIsolatedEnv({
      PATH: '/usr/bin',
      HOME: '/home/testuser',
      GOPROXY: 'https://mirrors.tencent.com/go,direct',
      TERM: 'xterm-256color',
    }),
  );
});

test('every process-spawning TUI test scrubs the inherited environment', () => {
  const pty = readFileSync(`${HERE}tui-pty.py`, 'utf8');
  assert.match(pty, /if key\.startswith\("CLASHTUI_"\)/, 'the PTY tour scrubs CLASHTUI_*');
  assert.match(pty, /"http_proxy"/, 'the PTY tour scrubs proxy variables');
  for (const path of TUI_TESTS.filter((entry) => entry.endsWith('.mjs'))) {
    const source = readFileSync(path, 'utf8');
    if (!/spawnSync|spawn\(|\bexec\(/.test(source)) continue;
    if (relative(path) === 'helpers.mjs') continue;
    assert.match(
      source,
      /isolatedProcessEnv|assertIsolatedEnv/,
      `${path} must scrub the environment before spawning`,
    );
    assert.doesNotMatch(source, /env:\s*\{\s*\.\.\.process\.env\s*\}/, `${path} spreads process.env`);
  }
});

test('TUI tests never write into the repository config or state trees', () => {
  for (const path of TUI_TESTS) {
    if (path.endsWith('tui-pty.py')) continue;
    const source = readFileSync(path, 'utf8');
    for (const forbidden of [
      /writeFileSync\([^)]*\.config\/clashtui/,
      /writeFileSync\([^)]*\.local\/share\/clashtui/,
      /CLASHTUI_INSTANCE\s*=\s*['"]\/home/,
    ]) {
      assert.doesNotMatch(source, forbidden, `${path}: ${String(forbidden)}`);
    }
  }
  // Fixtures may only write inside temporary directories.
  const fixture = readFileSync(`${HERE}fixtures/tui-fixture.mjs`, 'utf8');
  assert.doesNotMatch(fixture, /writeFileSync\(['"]\/(?!tmp)/);
});
