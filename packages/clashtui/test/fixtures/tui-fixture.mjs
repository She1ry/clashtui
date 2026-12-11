/**
 * Isolated TUI test fixture (task 1.1).
 *
 * Every TUI component/frame/PTY test renders fixed data through this module so
 * that three things are guaranteed by construction:
 *
 * 1. The clock is frozen, so frames and golden files are deterministic.
 * 2. No request leaves the process: the fake backend listens on a temporary
 *    loopback port and records each request for assertions.
 * 3. Inherited production environment (instance root, config dir, control
 *    socket, HTTP proxy) is removed and any attempt to re-introduce it fails.
 *
 * Anything a test wants to prove about side effects has to be expressed as one
 * of the assertions below (`assertIdle`, `assertOnly`, ...), not as a comment.
 */

import { createServer } from 'node:http';
import { PassThrough, Writable } from 'node:stream';

import * as React from 'react';
import { render } from 'ink';

import { ActionRegistry } from '../../dist/index.js';

/** One instant for every fixture frame; never `Date.now()`. */
export const FIXED_NOW = '2026-11-30T12:00:00.000Z';
export const FIXED_END = '2026-11-30T12:00:07.500Z';
export const FIXED_LOCALE = 'C.UTF-8';

/**
 * Variables that either point a process at a real instance or route traffic
 * away from the loopback fake backend. Tests must never inherit them.
 */
export const PRODUCTION_ENV_KEYS = [
  'CLASHTUI_INSTANCE',
  'CLASHTUI_CONFIG_DIR',
  'CLASHTUI_CONFIG_ROOT',
  'CLASHTUI_RUNTIME_DIR',
  'CLASHTUI_CONTROL_SOCKET',
  'CLASHTUI_CONTROL_TOKEN',
  'CLASHTUI_API_BASE',
  'CLASHTUI_SOCKET',
  'CLASHTUI_URL',
  'CLASHTUI_DAEMON_URL',
  'CLASHTUI_V2_FIXTURE_API',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
];

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost', '[::1]']);
const PRODUCTION_PATH =
  /(^|\/)\.config\/clashtui|(^|\/)\.local\/share\/clashtui|(^|\/)run\/clashtui|(^|\/)\.engram(\/|$)/;

/** A value is safe when it is absent, loopback-only or a temp directory. */
export function isIsolatedValue(key, value) {
  if (typeof value !== 'string' || value === '') return true;
  if (PRODUCTION_PATH.test(value)) return false;
  // Only clashtui endpoints must be loopback; an unrelated toolchain mirror
  // (GOPROXY, npm registry) says nothing about where this process may connect.
  const owned = key.startsWith('CLASHTUI_') || key === 'TERM_PROGRAM_SOCKET';
  if (!owned || !/^(https?|wss?):\/\//.test(value)) return true;
  try {
    return LOOPBACK_HOSTS.has(new URL(value).hostname);
  } catch {
    return false;
  }
}

/**
 * Throws when the environment could reach a production instance, the user's
 * config directory or a non-loopback endpoint. Call it before spawning.
 */
export function assertIsolatedEnv(env, label = 'tui fixture') {
  for (const key of PRODUCTION_ENV_KEYS) {
    if (env[key] !== undefined) {
      throw new Error(`${label}: ${key} must not be set (value: ${String(env[key])})`);
    }
  }
  for (const [key, value] of Object.entries(env)) {
    if (!isIsolatedValue(key, value)) {
      throw new Error(`${label}: ${key}=${String(value)} is not isolated`);
    }
  }
  return env;
}

/**
 * A scrubbed environment: no production instance, no proxy, fixed locale and
 * terminal. PTY fixtures and spawned daemons start from exactly this map.
 */
export function isolatedEnv(overrides = {}) {
  const base = { ...process.env };
  for (const key of PRODUCTION_ENV_KEYS) delete base[key];
  const env = {
    ...base,
    TZ: 'UTC',
    LANG: FIXED_LOCALE,
    LC_ALL: FIXED_LOCALE,
    TERM: 'xterm-256color',
    ...overrides,
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
  }
  return env;
}

// ---------------------------------------------------------------- clock

/**
 * Replace the global clock with FIXED_NOW. Returns a restore function; tests
 * use `withFrozenClock` so the clock is always put back.
 */
export function freezeClock(now = FIXED_NOW) {
  const RealDate = Date;
  const fixed = new RealDate(now).getTime();
  class FrozenDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(fixed);
      else super(...args);
    }

    static now() {
      return fixed;
    }
  }
  globalThis.Date = FrozenDate;
  return () => {
    globalThis.Date = RealDate;
  };
}

export async function withFrozenClock(fn, now = FIXED_NOW) {
  const restore = freezeClock(now);
  try {
    return await fn();
  } finally {
    restore();
  }
}

// ------------------------------------------------------------- recorder

/**
 * Ordered request log shared by the HTTP fake backend and the IPC fake client.
 * The recorder is the only source of truth for "did this page talk to a
 * backend?", so every assertion about side effects goes through it.
 */
export class RequestRecorder {
  constructor() {
    this.requests = [];
  }

  record(method, path, body = undefined) {
    this.requests.push({ method, path, body, at: FIXED_NOW });
    return this.requests.at(-1);
  }

  get count() {
    return this.requests.length;
  }

  paths() {
    return this.requests.map((entry) => `${entry.method} ${entry.path}`);
  }

  clear() {
    this.requests.length = 0;
  }

  /** No request at all: browsing, focusing and resizing must stay silent. */
  assertIdle(label = 'fixture') {
    if (this.requests.length !== 0) {
      throw new Error(`${label}: expected no requests, saw ${this.paths().join(', ')}`);
    }
  }

  /** Every request must match; the first offender is named. */
  assertOnly(allowed, label = 'fixture') {
    const ok = (entry) =>
      allowed.some((rule) =>
        typeof rule === 'string'
          ? `${entry.method} ${entry.path}` === rule
          : rule.method === entry.method && rule.path === entry.path,
      );
    const extra = this.requests.find((entry) => !ok(entry));
    if (extra !== undefined) {
      throw new Error(`${label}: unexpected ${extra.method} ${extra.path}`);
    }
  }

  /** Only declared read routes; a mutation is a side effect the test forbids. */
  assertReadOnly(label = 'fixture') {
    const write = this.requests.find((entry) => entry.method !== 'GET');
    if (write !== undefined) {
      throw new Error(`${label}: unexpected ${write.method} ${write.path}`);
    }
  }

  /** Snapshot for golden comparisons and failure messages. */
  summary() {
    return this.paths();
  }
}

// --------------------------------------------------------------- backend

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  if (chunks.length === 0) return undefined;
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * A temporary HTTP fake backend on 127.0.0.1:0. It records every request, so a
 * preview run can assert that it produced no business request at all.
 */
export class FixedBackend {
  constructor(server, recorder, port) {
    this.server = server;
    this.recorder = recorder;
    this.port = port;
    this.url = `http://127.0.0.1:${String(port)}`;
  }

  static async start(options = {}) {
    const recorder = options.recorder ?? new RequestRecorder();
    const server = createServer(async (request, response) => {
      const body = await readBody(request);
      const path = (request.url ?? '/').split('?')[0] ?? '/';
      recorder.record(request.method ?? 'GET', path, body);
      const handler = options.routes?.[`${request.method ?? 'GET'} ${path}`];
      if (handler === undefined) {
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: 'not_found' }));
        return;
      }
      const reply = typeof handler === 'function' ? handler(body, request) : handler;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(reply));
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (address === null || typeof address === 'string') {
      server.close();
      throw new Error('fixture backend did not bind a loopback port');
    }
    return new FixedBackend(server, recorder, address.port);
  }

  get requests() {
    return this.recorder.requests;
  }

  async stop() {
    await new Promise((resolve) => {
      this.server.close(() => {
        resolve();
      });
    });
  }
}

// ------------------------------------------------------------- IPC fake

/**
 * `IpcClient`-shaped fake used by workflow/root tests. It answers from fixed
 * data and records every request, so a component test proves "no request" by
 * `client.recorder.assertIdle()` instead of trusting a comment.
 */
export function fixedIpcClient(data = {}, options = {}) {
  const recorder = options.recorder ?? new RequestRecorder();
  const routes = new Map(Object.entries(data.routes ?? {}));
  const errors = new Map(Object.entries(data.errors ?? {}));
  return {
    recorder,
    calls: recorder.requests,
    routes,
    errors,
    on(method, path, handler) {
      routes.set(`${method} ${path}`, handler);
      return this;
    },
    async status() {
      recorder.record('GET', '/v1/app/status');
      const error = errors.get('GET /v1/app/status');
      if (error !== undefined) throw error;
      return data.status ?? { state: { revision: 1 }, daemon: { pendingOperations: 0 } };
    },
    async request(method, path, body) {
      recorder.record(method, path, body);
      const key = `${method} ${path}`;
      const error = errors.get(key);
      if (error instanceof Error) throw error;
      const handler = routes.get(key);
      if (handler === undefined && data.redirect !== undefined) {
        return data.redirect(method, path, body);
      }
      if (handler === undefined) throw new Error(`unexpected ${method} ${path}`);
      return typeof handler === 'function' ? handler(body) : handler;
    },
  };
}

// ------------------------------------------------------ fixed fixture data

export const FIXED_PROFILES = [
  {
    profileId: 'prof_a',
    name: 'alpha',
    sourceKind: 'url',
    savedGenerationId: 'gen_a1',
    activeGenerationId: 'gen_a1',
    active: 'applied',
    revision: 4,
    overrideKind: 'script',
    schedule: { enabled: true, intervalSeconds: 21600, nextDueAt: '2026-11-30T18:00:00.000Z' },
  },
  {
    profileId: 'prof_b',
    name: 'beta airport',
    sourceKind: 'file',
    savedGenerationId: 'gen_b1',
    activeGenerationId: null,
    active: 'saved_pending_start',
    revision: 2,
    overrideKind: 'plain',
    schedule: { enabled: false, intervalSeconds: null, nextDueAt: null },
  },
  {
    profileId: 'prof_c',
    name: 'gamma with a very long profile name that has to be truncated somewhere',
    sourceKind: 'url',
    savedGenerationId: 'gen_c1',
    activeGenerationId: null,
    active: 'saved',
    revision: 1,
    overrideKind: 'mixin',
    schedule: { enabled: false, intervalSeconds: null, nextDueAt: null },
  },
];

export const FIXED_GROUPS = {
  PROXY: {
    type: 'Selector',
    now: 'Los Angeles 01',
    all: ['Los Angeles 01', 'Los Angeles 02', 'Tokyo 01', 'HK 01', 'DIRECT'],
    testable: ['Los Angeles 01', 'Los Angeles 02', 'Tokyo 01', 'HK 01'],
  },
  AUTO: {
    type: 'URLTest',
    now: 'Tokyo 01',
    all: ['Tokyo 01', 'HK 01', 'DIRECT'],
    testable: ['Tokyo 01', 'HK 01'],
  },
  DIRECT: { type: 'Direct', now: 'DIRECT', all: ['DIRECT'], testable: [] },
};

export const FIXED_NODES = [
  { key: 'PROXY/Los Angeles 01', name: 'Los Angeles 01', delayMs: 42, status: 'ok' },
  { key: 'PROXY/Los Angeles 02', name: 'Los Angeles 02', delayMs: 187, status: 'ok' },
  { key: 'PROXY/Tokyo 01', name: 'Tokyo 01', delayMs: null, status: 'testing' },
  { key: 'PROXY/HK 01', name: 'HK 01', delayMs: null, status: 'timeout' },
  { key: 'PROXY/DIRECT', name: 'DIRECT', delayMs: 0, status: 'ok' },
];

export const FIXED_OPERATIONS = [
  {
    operationId: 'op_refresh_1',
    kind: 'profile.refresh',
    state: 'succeeded',
    stage: 'published',
    acceptedAt: '2026-11-30T11:58:00.000Z',
    updatedAt: '2026-11-30T11:58:04.000Z',
    finishedAt: '2026-11-30T11:58:04.000Z',
    elapsedMs: 4000,
    failure: null,
  },
  {
    operationId: 'op_probe_1',
    kind: 'proxy.group.test',
    state: 'running',
    stage: 'probing',
    acceptedAt: '2026-11-30T11:59:30.000Z',
    updatedAt: '2026-11-30T12:00:00.000Z',
    finishedAt: null,
    elapsedMs: 30000,
    failure: null,
  },
  {
    operationId: 'op_use_1',
    kind: 'profile.use',
    state: 'failed',
    stage: 'publishing',
    acceptedAt: '2026-11-30T11:40:00.000Z',
    updatedAt: '2026-11-30T11:40:02.000Z',
    finishedAt: '2026-11-30T11:40:02.000Z',
    elapsedMs: 2000,
    failure: { code: 'publish_conflict', message: 'the active profile changed during publish' },
  },
];

export const FIXED_CONNECTIONS = [
  {
    key: 'conn-1',
    host: 'example.com',
    destination: '93.184.216.34:443',
    rule: 'DOMAIN-SUFFIX',
    chains: ['PROXY', 'Los Angeles 01'],
  },
  {
    key: 'conn-2',
    host: 'api.github.com',
    destination: '140.82.121.6:443',
    rule: 'DOMAIN',
    chains: ['PROXY', 'Tokyo 01'],
  },
];

export const FIXED_LOGS = [
  { key: 'log-1', time: '2026-11-30T11:59:58.000Z', type: 'info', payload: 'rules rebuilt' },
  { key: 'log-2', time: '2026-11-30T11:59:59.000Z', type: 'warning', payload: 'provider stale' },
  { key: 'log-3', time: '2026-11-30T12:00:00.000Z', type: 'error', payload: 'probe timeout in group PROXY' },
];

export const FIXED_HEALTH = {
  daemon: 'online',
  core: 'running',
  coreVersion: 'v1.19.29',
  mode: 'rule',
  tun: 'disabled',
  mixedPort: 7890,
  connections: 12,
  uploadBps: 24576,
  downloadBps: 1310720,
  quota: { usedBytes: 32212254720, totalBytes: 107374182400, expiresAt: '2026-12-31T00:00:00.000Z' },
  refresh: { lastAt: '2026-11-30T11:58:04.000Z', nextAt: '2026-11-30T17:58:04.000Z', ok: true },
  exit: { ip: '198.51.100.7', checkedAt: '2026-11-30T11:50:00.000Z', generationId: 'gen_a1', revision: 4 },
  issues: [],
};

// ------------------------------------------------------- frame harness

/** Strip the SGR/cursor sequences a test does not want to compare. */
export function stripAnsi(text) {
  return text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
}

/**
 * Ink paints every update as a synchronized block (`CSI ?2026h … CSI ?2026l`).
 * Only the last block is the settled screen; earlier blocks are intermediate
 * renders and must not be counted as extra rows.
 */
export function lastSynchronizedFrame(raw) {
  const start = raw.lastIndexOf('\x1b[?2026h');
  if (start < 0) return raw;
  const tail = raw.slice(start + '\x1b[?2026h'.length);
  const end = tail.lastIndexOf('\x1b[?2026l');
  return end < 0 ? tail : tail.slice(0, end);
}

/**
 * Normalise an Ink frame into the final cell grid: control sequences removed,
 * trailing padding kept out, CRLF collapsed. Two frames with the same visible
 * cells compare equal regardless of the escape sequence used to paint them.
 */
export function normalizeFrame(raw) {
  return stripAnsi(lastSynchronizedFrame(raw))
    .replace(/\r\n/g, '\n')
    .replace(/\n{2,}$/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+$/g, ''))
    .join('\n')
    .replace(/\n+$/g, '');
}

/**
 * Render one React element through real Ink into a bounded stdout, then return
 * the settled frame. `debug:false` keeps one frame instead of an append log.
 */
export async function renderFrame(element, columns, rows, options = {}) {
  let raw = '';
  class Out extends Writable {
    constructor() {
      super();
      this.columns = columns;
      this.rows = rows;
      this.isTTY = true;
    }

    _write(chunk, _encoding, callback) {
      raw += chunk.toString();
      callback();
    }
  }
  const stdout = new Out();
  const stdin = new PassThrough();
  stdin.isTTY = true;
  stdin.setRawMode = () => {};
  stdin.resume?.();
  process.env.COLUMNS = String(columns);
  process.env.LINES = String(rows);
  const instance = render(React.createElement(React.Fragment, null, element), {
    stdout,
    stderr: stdout,
    stdin,
    debug: false,
    exitOnCtrlC: false,
    patchConsole: false,
  });
  const settle = options.settle ?? 120;
  await new Promise((resolve) => setTimeout(resolve, settle));
  instance.unmount();
  const frame = normalizeFrame(raw);
  return {
    raw,
    frame,
    lines: frame === '' ? [] : frame.split('\n'),
    width: columns,
    rows,
  };
}

/** Maximum rendered row/column usage, including wide characters. */
export function measureFrame(frame) {
  const lines = frame === '' ? [] : frame.split('\n');
  let widest = 0;
  for (const line of lines) {
    let width = 0;
    for (const character of line) {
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
    widest = Math.max(widest, width);
  }
  return { rows: lines.length, columns: widest };
}

// ------------------------------------------------- prototype view models

/** The fixed page table used by every prototype and preview. */
export const NAVIGATION = [
  { id: 'overview', label: 'Overview', index: 1 },
  { id: 'proxies', label: 'Proxies', index: 2 },
  { id: 'profiles', label: 'Profiles', index: 3 },
  { id: 'connections', label: 'Connections', index: 4 },
  { id: 'logs', label: 'Logs', index: 5 },
  { id: 'activity', label: 'Activity', index: 6 },
  { id: 'system', label: 'System', index: 7 },
];

export const PAGES = {
  overview: {
    scope: 'overview',
    actions: [
      { id: 'overview.check-exit', label: 'Check exit IP', accelerator: 'e', risk: 'immediate', enabled: true },
      { id: 'overview.open-proxies', label: 'Open Proxies', accelerator: 'p', risk: 'immediate', enabled: true },
      { id: 'overview.refresh', label: 'Refresh profile', accelerator: 'r', risk: 'immediate', enabled: true },
      { id: 'overview.switch', label: 'Switch profile', accelerator: 'S', risk: 'impact-aware', enabled: true },
    ],
  },
  proxies: {
    scope: 'proxies',
    actions: [
      { id: 'proxies.test-group', label: 'Test current group', accelerator: 't', risk: 'immediate', enabled: true },
      { id: 'proxies.select-node', label: 'Select node', accelerator: 'Enter', risk: 'immediate', enabled: true },
      { id: 'proxies.filter', label: 'Filter nodes', accelerator: '/', risk: 'immediate', enabled: true },
      { id: 'proxies.next-group', label: 'Next group', accelerator: ']', risk: 'immediate', enabled: true },
    ],
  },
  profiles: {
    scope: 'profiles',
    actions: [
      { id: 'profile.use', label: 'Use profile', accelerator: 'u', risk: 'impact-aware', enabled: true },
      { id: 'profile.save', label: 'Save schedule', accelerator: 'Enter', risk: 'explicit-save', enabled: true },
      { id: 'profile.refresh', label: 'Refresh profile', accelerator: 'r', risk: 'immediate', enabled: false, disabledReason: 'daemon offline' },
      { id: 'profile.remove', label: 'Remove profile', accelerator: 'X', risk: 'destructive', enabled: true },
    ],
  },
  activity: {
    scope: 'activity',
    actions: [
      { id: 'activity.filter', label: 'Filter state', accelerator: 'f', risk: 'immediate', enabled: true },
      { id: 'activity.cancel', label: 'Cancel operation', accelerator: 'x', risk: 'destructive', enabled: true },
      { id: 'activity.details', label: 'Operation details', accelerator: 'Enter', risk: 'immediate', enabled: true },
    ],
  },
  connections: {
    scope: 'connections',
    actions: [
      { id: 'connection.close', label: 'Close connection', accelerator: 'x', risk: 'immediate', enabled: true },
      { id: 'connection.close-all', label: 'Close all', accelerator: 'X', risk: 'destructive', enabled: true },
      { id: 'connections.refresh', label: 'Refresh', accelerator: 'r', risk: 'immediate', enabled: true },
    ],
  },
  logs: {
    scope: 'logs',
    actions: [
      { id: 'logs.pause', label: 'Pause stream', accelerator: ' ', risk: 'immediate', enabled: true },
      { id: 'logs.follow', label: 'Follow tail', accelerator: 'f', risk: 'immediate', enabled: true },
      { id: 'logs.filter', label: 'Filter lines', accelerator: '/', risk: 'immediate', enabled: true },
      { id: 'logs.clear', label: 'Clear view', accelerator: 'c', risk: 'immediate', enabled: true },
    ],
  },
  system: {
    scope: 'system',
    actions: [
      { id: 'system.mode', label: 'Set mode', accelerator: 'm', risk: 'immediate', enabled: true },
      { id: 'system.refresh', label: 'Refresh', accelerator: 'r', risk: 'immediate', enabled: true },
      { id: 'system.restart', label: 'Restart core', accelerator: 'R', risk: 'destructive', enabled: true },
      {
        id: 'system.reinstall',
        label: 'Reinstall core',
        accelerator: 'I',
        risk: 'destructive',
        enabled: false,
        disabledReason: 'core update in progress',
      },
    ],
  },
};

export function pageActions(page, focusedId = null) {
  const spec = PAGES[page];
  const registry = new ActionRegistry(
    spec.actions.map((action) => ({
      ...action,
      scope: spec.scope,
      feedback: 'inline',
      visible: true,
      target: null,
      run: () => {
        throw new Error('fixture actions are never executed');
      },
    })),
  );
  return {
    registry,
    buttons: registry.buttons(spec.scope, focusedId),
    views: registry.forScope(spec.scope),
    focusedId: focusedId ?? (spec.actions[0]?.id ?? null),
  };
}

export function connectionsModel(overrides = {}) {
  const rows = [
    {
      key: 'conv_1',
      host: 'chatgpt.com',
      destination: '104.18.32.47:443',
      rule: 'GPT',
      chains: ['PROXY', 'Los Angeles 01'],
      download: 4_194_304,
      upload: 262_144,
    },
    {
      key: 'conv_2',
      host: 'gstatic.com',
      destination: '142.250.4.94:443',
      rule: 'GEOSITE/google',
      chains: ['DIRECT'],
      download: 65_536,
      upload: 8_192,
    },
    {
      key: 'conv_3',
      host: 'unknown',
      destination: '20.205.243.166:22',
      rule: 'MATCH',
      chains: ['PROXY', 'Tokyo 01'],
      download: 1_048_576,
      upload: 524_288,
    },
  ];
  return {
    rows,
    total: 12,
    selectedKey: 'conv_1',
    filter: '',
    loadedAt: '2026-11-30T11:59:58.000Z',
    stale: false,
    error: null,
    detail: { ...rows[0], chains: ['PROXY', 'Los Angeles 01'] },
    detailOpen: false,
    loading: false,
    ...overrides,
  };
}

export function logsModel(overrides = {}) {
  const rows = [
    {
      time: '2026-11-30T11:59:30.000Z',
      type: 'info',
      payload: 'proxy group PROXY delay test started (74 nodes, concurrency 5)',
    },
    {
      time: '2026-11-30T11:59:34.000Z',
      type: 'warning',
      payload: '9 of 74 nodes timed out; last snapshot kept',
    },
    {
      time: '2026-11-30T11:59:58.000Z',
      type: 'debug',
      payload: 'dial 104.18.32.47:443 via Los Angeles 01 in 42ms',
    },
  ];
  return {
    rows,
    filter: '',
    paused: false,
    following: true,
    stale: false,
    error: null,
    streamError: null,
    loadedAt: '2026-11-30T11:59:58.000Z',
    offset: 0,
    total: 128,
    ...overrides,
  };
}

export function activityModel(overrides = {}) {
  const operations = [
    {
      operationId: 'op_test',
      kind: 'proxy.group.test',
      state: 'running',
      stage: 'testing PROXY',
      acceptedAt: '2026-11-30T11:59:30.000Z',
      updatedAt: '2026-11-30T11:59:34.000Z',
      finishedAt: null,
      elapsedMs: 4200,
      error: null,
      result: null,
    },
    {
      operationId: 'op_refresh',
      kind: 'profile.refresh',
      state: 'succeeded',
      stage: null,
      acceptedAt: '2026-11-30T11:58:01.000Z',
      updatedAt: '2026-11-30T11:58:04.000Z',
      finishedAt: '2026-11-30T11:58:04.000Z',
      elapsedMs: 3100,
      error: null,
      result: 'generation gen_df313784',
    },
    {
      operationId: 'op_use',
      kind: 'profile.use',
      state: 'failed',
      stage: null,
      acceptedAt: '2026-11-30T11:40:02.000Z',
      updatedAt: '2026-11-30T11:40:03.000Z',
      finishedAt: '2026-11-30T11:40:03.000Z',
      elapsedMs: 900,
      error: { code: 'revision_conflict', message: 'plan_conflict: revision changed' },
      result: null,
    },
  ];
  return {
    operations,
    filter: 'all',
    selectedId: 'op_test',
    detailOpen: false,
    linkedId: null,
    stale: false,
    error: null,
    loadedAt: '2026-11-30T11:59:58.000Z',
    offset: 0,
    ...overrides,
  };
}

export function systemModel(overrides = {}) {
  return {
    instance: {
      instanceId: 'default',
      backend: 'unix:/run/clashtui/default.sock',
      user: 'ubuntu',
      controller: '127.0.0.1:9090',
      mixedPort: 7890,
    },
    core: { state: 'running', version: 'v1.19.29' },
    service: { name: 'clashtui.service', state: 'running' },
    network: { mode: 'rule', tun: false, mixedPort: 7890, exitIp: '198.51.100.7' },
    doctor: [
      { id: 'core', status: 'ok', summary: 'core running v1.19.29' },
      { id: 'controller', status: 'ok', summary: 'controller reachable on 9090' },
      { id: 'tun', status: 'warn', summary: 'TUN is disabled' },
      { id: 'network', status: 'skipped', summary: 'probe disabled in fixtures' },
    ],
    settings: {
      modeDraft: 'rule',
      modeSaved: true,
      pendingRestart: false,
      revision: 12,
      pendingOperations: 1,
      diskUsedBytes: 41_943_040,
      diskFreeBytes: 8_589_934_592,
      loadedAt: '2026-11-30T11:59:58.000Z',
    },
    problem: null,
    loading: false,
    ...overrides,
  };
}

export function overviewModel(overrides = {}) {
  return {
    profile: { name: 'alpha airport', sourceKind: 'url', state: 'applied' },
    daemon: { status: 'online', pendingOperations: 1 },
    core: { state: 'running', version: 'v1.19.29' },
    mode: 'rule',
    tun: { enabled: false, stack: null },
    ports: { mixed: 7890 },
    traffic: { uploadBps: 24_576, downloadBps: 1_310_720, connections: 12, measured: true },
    quota: { usedBytes: 32_212_254_720, totalBytes: 107_374_182_400, expiresAt: '2026-12-31T00:00:00.000Z' },
    refresh: { lastAt: '2026-11-30T11:58:04.000Z', nextAt: '2026-11-30T17:58:04.000Z', ok: true },
    proxy: {
      group: 'PROXY',
      node: 'Los Angeles 01',
      delayMs: 42,
      testedAt: '2026-11-30T11:59:58.000Z',
      stale: false,
    },
    egress: { ip: '198.51.100.7', checkedAt: '2026-11-30T11:50:00.000Z', stale: false, sourcesDisagree: false },
    issues: [],
    activity: [
      { kind: 'profile.refresh', state: 'succeeded', at: '2026-11-30T11:58:04.000Z' },
      { kind: 'proxy.group.test', state: 'running', at: '2026-11-30T11:59:30.000Z' },
    ],
    ...overrides,
  };
}

export function proxiesModel(overrides = {}) {
  return {
    controls: { filter: '', sort: 'delay' },
    group: {
      name: 'PROXY',
      type: 'Selector',
      currentKey: 'PROXY/Los Angeles 01',
      currentName: 'Los Angeles 01',
      manual: true,
      nodeCount: 5,
    },
    groups: ['PROXY', 'AUTO', 'DIRECT'],
    nodes: FIXED_NODES.map((node) => ({
      key: node.key,
      name: node.name,
      delayMs: node.delayMs,
      status: node.status,
      checkedAt: node.status === 'ok' ? '2026-11-30T11:59:58.000Z' : null,
      stale: false,
    })),
    testedAt: '2026-11-30T11:59:58.000Z',
    stale: false,
    error: null,
    round: { state: 'done', scope: 'PROXY', elapsedMs: 4200 },
    capability: { canTest: true, reason: null },
    ...overrides,
  };
}

export function profilesModel(overrides = {}) {
  const rows = FIXED_PROFILES.map((profile) => ({
    profileId: profile.profileId,
    name: profile.name,
    sourceKind: profile.sourceKind,
    state: profile.active,
    active: profile.profileId === FIXED_PROFILES[0].profileId,
    revision: profile.revision,
  }));
  return {
    profiles: rows,
    detail: {
      ...rows[0],
      savedGenerationId: 'gen_a1',
      activeGenerationId: 'gen_a1',
      quota: { usedBytes: 32_212_254_720, totalBytes: 107_374_182_400, expiresAt: '2026-12-31T00:00:00.000Z' },
      refresh: { lastAt: '2026-11-30T11:58:04.000Z', nextAt: '2026-11-30T17:58:04.000Z', ok: true, message: null },
      override: { kind: 'script', bound: true, assetId: 'asset_a' },
      schedule: { enabled: true, intervalSeconds: 21600, nextDueAt: '2026-11-30T17:58:04.000Z' },
      activation: {
        effect: 'reload',
        reasons: ['current ports match the saved generation'],
        targetGenerationId: 'gen_a1',
        expectedRevision: 4,
        stale: false,
      },
      validation: { ok: true, message: null },
    },
    draft: { intervalSeconds: '21600', saved: true, valid: true, message: null },
    readError: null,
    confirm: null,
    ...overrides,
  };
}

// ------------------------------------------------- interactive Ink harness

/**
 * Render an interactive app and drive it through stdin. `debug:true` makes Ink
 * write each frame as its own chunk, so `frame()` is the last full frame.
 */
export async function renderInteractive(element, columns, rows, options = {}) {
  const chunks = [];
  let width = columns;
  let height = rows;
  class Out extends Writable {
    constructor() {
      super();
      this.isTTY = true;
    }

    get columns() {
      return width;
    }

    get rows() {
      return height;
    }

    _write(chunk, _encoding, callback) {
      chunks.push(chunk.toString());
      callback();
    }

    setSize(nextColumns, nextRows) {
      width = nextColumns;
      height = nextRows;
      this.emit('resize');
    }
  }
  const stdout = new Out();
  const stdin = new PassThrough();
  stdin.isTTY = true;
  stdin.setRawMode = () => {};
  const instance = render(React.createElement(React.Fragment, null, element), {
    stdout,
    stderr: stdout,
    stdin,
    debug: true,
    exitOnCtrlC: false,
    patchConsole: false,
  });
  const settle = options.settle ?? 160;
  await new Promise((resolve) => setTimeout(resolve, settle));
  const lastFrame = () => {
    const painted = chunks.filter((chunk) => chunk.trim() !== '');
    return normalizeFrame(painted.at(-1) ?? '');
  };
  return {
    frame: lastFrame,
    lines: () => {
      const frame = lastFrame();
      return frame === '' ? [] : frame.split('\n');
    },
    all: () => chunks.join(''),
    send: async (text, wait = settle) => {
      stdin.write(text);
      await new Promise((resolve) => setTimeout(resolve, wait));
    },
    resize: async (nextColumns, nextRows, wait = settle) => {
      stdout.setSize(nextColumns, nextRows);
      await new Promise((resolve) => setTimeout(resolve, wait));
    },
    close: () => instance.unmount(),
    stdout,
    stdin,
  };
}
