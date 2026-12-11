/**
 * Script override protocol v1 (migration task 3.2).
 */

import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  ExtensionError,
  applyScriptOverride,
  assertJsonCompatible,
  parseScriptOutput,
  scriptHookPaths,
  yamlToJsonStrict,
} from '../dist/index.js';

function scriptFile(code) {
  const dir = mkdtempSync(join(tmpdir(), 'clashtui-hook-'));
  const path = join(dir, 'hook.mjs');
  writeFileSync(path, code);
  return path;
}

function settings(script, overrides = {}) {
  return {
    enabled: true,
    runtime: process.execPath,
    script,
    timeoutMs: 5000,
    maxOutputBytes: 4 * 1024 * 1024,
    ...overrides,
  };
}

const candidate = () => ({
  mode: 'rule',
  'log-level': 'info',
  rules: ['MATCH,DIRECT'],
});

test('a valid hook receives the full candidate and rewrites it', async () => {
  const script = scriptFile(`
let raw = '';
for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw);
if (input.schemaVersion !== 1) throw new Error('bad schema');
input.config['log-level'] = 'warning';
input.config['seen-profile'] = input.profile.name;
process.stdout.write(JSON.stringify({ schemaVersion: 1, config: input.config }));
`);
  const result = await applyScriptOverride(
    candidate(),
    settings(script),
    '/tmp',
    'real',
  );
  assert.equal(result['log-level'], 'warning');
  assert.equal(result['seen-profile'], 'real');
  assert.deepEqual(result.rules, ['MATCH,DIRECT']);
});

test('the shipped example hook produces a compatible rewrite', async () => {
  const example = new URL('../../../examples/override.mjs', import.meta.url);
  const result = await applyScriptOverride(
    candidate(),
    settings(example.pathname),
    '/tmp',
    'real',
  );
  assert.equal(result['log-level'], 'warning');
  assert.equal(result.mode, 'rule');
});

test('a missing script fails with the documented message', async () => {
  await assert.rejects(
    applyScriptOverride(
      candidate(),
      settings('/definitely/not/here.mjs'),
      '/tmp',
      'real',
    ),
    (error) =>
      error instanceof ExtensionError &&
      /script_override is enabled but the script file was not found/.test(
        error.message,
      ),
  );
});

test('a missing runtime is reported as a startup failure', async () => {
  const script = scriptFile('process.stdout.write("{}");');
  await assert.rejects(
    applyScriptOverride(
      candidate(),
      settings(script, { runtime: '/definitely/not/node' }),
      '/tmp',
      'real',
    ),
    (error) =>
      error instanceof ExtensionError &&
      /Failed to start the Node.js override runtime/.test(error.message),
  );
});

test('non-zero exits include a bounded, redaction-safe stderr summary', async () => {
  const script = scriptFile(`
process.stderr.write('x'.repeat(1000));
process.exit(3);
`);
  await assert.rejects(
    applyScriptOverride(candidate(), settings(script), '/tmp', 'real'),
    (error) =>
      error instanceof ExtensionError &&
      /script override exited with exit code 3/.test(error.message) &&
      error.message.includes('x'.repeat(800)) &&
      error.message.includes('[truncated]') &&
      !error.message.includes('mode'),
  );
});

test('timeout kills the script', async () => {
  const script = scriptFile('setInterval(() => {}, 1000);');
  await assert.rejects(
    applyScriptOverride(
      candidate(),
      settings(script, { timeoutMs: 200 }),
      '/tmp',
      'real',
    ),
    /script override timed out after 200 ms and was terminated/,
  );
});

test('stdout must be exactly one valid protocol object', async () => {
  const cases = [
    ['', /stdout is empty/],
    ["console.log('hello')", /not a single valid JSON object/],
    ["process.stdout.write('{}{}')", /not a single valid JSON object/],
    [
      'process.stdout.write(JSON.stringify({schemaVersion:"1",config:{}}))',
      /schemaVersion' must be the number 1/,
    ],
    [
      'process.stdout.write(JSON.stringify({schemaVersion:2,config:{}}))',
      /schemaVersion' must be the number 1/,
    ],
    [
      'process.stdout.write(JSON.stringify({schemaVersion:1,config:[]}))',
      /'config' must be a JSON object/,
    ],
    [
      'process.stdout.write(JSON.stringify({schemaVersion:1}))',
      /missing the 'config' field/,
    ],
    [
      'process.stdout.write(Buffer.from([0xff]))',
      /not valid UTF-8/,
    ],
  ];
  for (const [code, message] of cases) {
    const script = scriptFile(code);
    await assert.rejects(
      applyScriptOverride(candidate(), settings(script), '/tmp', 'real'),
      (error) => error instanceof ExtensionError && message.test(error.message),
      code,
    );
  }
});

test('input and output byte caps are enforced', async () => {
  await assert.rejects(
    applyScriptOverride(
      { a: 'x'.repeat(500) },
      settings(scriptFile('process.stdout.write("{}");'), {
        maxOutputBytes: 100,
      }),
      '/tmp',
      'real',
    ),
    /script input \(\d+ bytes\) exceeds max_output_bytes \(100\)/,
  );

  const big = scriptFile(`
let raw = '';
for await (const chunk of process.stdin) raw += chunk;
process.stdout.write(JSON.stringify({schemaVersion:1,config:{big:'x'.repeat(5000)}}));
`);
  await assert.rejects(
    applyScriptOverride(candidate(), settings(big, { maxOutputBytes: 200 }), '/tmp', 'real'),
    /script override stdout exceeded max_output_bytes \(200\)/,
  );
});

test('stderr over the diagnostic cap fails even on a successful exit', async () => {
  const script = scriptFile(`
let raw = '';
for await (const chunk of process.stdin) raw += chunk;
process.stderr.write('e'.repeat(70 * 1024));
process.stdout.write(raw.replace('"config"', '"config"'));
`);
  await assert.rejects(
    applyScriptOverride(candidate(), settings(script), '/tmp', 'real'),
    /script override stderr exceeded the diagnostic limit \(65536 bytes\)/,
  );
});

test('parseScriptOutput accepts only the v1 envelope', () => {
  assert.deepEqual(
    parseScriptOutput(
      Buffer.from(JSON.stringify({ schemaVersion: 1, config: { a: 1 } })),
    ),
    { a: 1 },
  );
});

test('strict YAML to JSON rejects values JSON cannot represent', () => {
  assert.deepEqual(yamlToJsonStrict('a: 1\nb: [true, null]\n'), {
    a: 1,
    b: [true, null],
  });
  assert.throws(
    () => yamlToJsonStrict('1: value\n'),
    /non-string YAML mapping key/,
  );
  assert.throws(
    () => yamlToJsonStrict('x: !custom value\n'),
    /tagged value/,
  );
});

test('assertJsonCompatible rejects non-JSON values', () => {
  assert.throws(() => assertJsonCompatible({ a: undefined }), /cannot represent/);
  assert.throws(() => assertJsonCompatible({ n: Number.NaN }), /not finite/);
  assert.throws(() => assertJsonCompatible({ b: 1n }), /cannot represent/);
  assert.throws(() => assertJsonCompatible({ d: new Date() }), /cannot represent/);
  assertJsonCompatible({ a: 1, b: [true, null, 'x'] });
});

test('the hook sees the post-override candidate', async () => {
  // The caller is responsible for stage order; this asserts the hook does not
  // re-apply the upstream override itself.
  const script = new URL('../../../examples/override.mjs', import.meta.url);
  const result = await applyScriptOverride(
    { mode: 'global', 'mixed-port': 7890 },
    settings(script.pathname),
    '/tmp',
    'real',
  );
  assert.equal(result.mode, 'global');
  assert.equal(result['mixed-port'], 7890);
  assert.equal(result['log-level'], 'warning');
});

test('a hook receives the path context it cannot derive from the candidate', async () => {
  // A v2 provider path (`./resources/proxy-provider/0.yaml`) is relative to a
  // generation directory that does not exist while the hook runs, so a hook that
  // wants to count the nodes a filter will match used to re-derive the layout by
  // hand and silently degrade when it changed.
  const root = mkdtempSync(join(tmpdir(), 'clashtui-hook-root-'));
  mkdirSync(join(root, 'generations', 'gen_active'), { recursive: true });
  writeFileSync(join(root, 'generations', 'gen_active', 'config.yaml'), 'mode: rule\n');
  mkdirSync(join(root, 'runtime', 'resources', 'proxy-provider'), { recursive: true });
  writeFileSync(join(root, 'runtime', 'resources', 'proxy-provider', '0.yaml'), 'proxies: []\n');
  writeFileSync(
    join(root, 'generations', 'gen_active', 'config.yaml'),
    [
      'mode: rule',
      'proxy-providers:',
      '  airlines:',
      '    type: http',
      '    url: https://example.invalid/sub',
      '    path: ./resources/proxy-provider/0.yaml',
      '',
    ].join('\n'),
  );
  symlinkSync(
    join('..', 'generations', 'gen_active', 'config.yaml'),
    join(root, 'runtime', 'current'),
  );
  const script = scriptFile(`
let raw = '';
for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw);
input.config['seen-paths'] = input.paths;
process.stdout.write(JSON.stringify({ schemaVersion: 1, config: input.config }));
`);
  const result = await applyScriptOverride(
    candidate(),
    settings(script),
    root,
    'real',
    scriptHookPaths(root, root),
  );
  const paths = result['seen-paths'];
  assert.equal(paths.instanceRoot, root);
  assert.equal(paths.configRoot, root);
  assert.equal(paths.runtimeDir, join(root, 'runtime'));
  assert.equal(paths.activeConfig, join(root, 'runtime', 'current'));
  assert.equal(
    paths.activeGenerationDir,
    join(root, 'generations', 'gen_active'),
    'the applied generation directory is what a filter check can read',
  );
  assert.deepEqual(
    paths.providerCache,
    {
      airlines: join(root, 'runtime', 'resources', 'proxy-provider', '0.yaml'),
    },
    'the candidate path is not rewritten yet, so the applied cache is the only addressable one',
  );
});

test('path context is absent when the caller cannot supply it, and never faked', async () => {
  const script = scriptFile(`
let raw = '';
for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw);
input.config['has-paths'] = Object.prototype.hasOwnProperty.call(input, 'paths');
process.stdout.write(JSON.stringify({ schemaVersion: 1, config: input.config }));
`);
  const root = mkdtempSync(join(tmpdir(), 'clashtui-hook-bare-'));
  const result = await applyScriptOverride(
    candidate(),
    settings(script),
    root,
    'real',
  );
  assert.equal(result['has-paths'], false);
  // No runtime/current yet: the directory is reported as null, not as a guess.
  assert.equal(scriptHookPaths(root, root).activeGenerationDir, null);
});
