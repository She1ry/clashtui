/**
 * Shell-free process runner (migration task 2.6).
 *
 * Uses the running Node executable for deterministic child scripts; every
 * test runs with an isolated process group and no shell.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ProcessError,
  processDiagnostic,
  redactSecrets,
  runProcess,
} from '../dist/index.js';

function node(code, extra = {}) {
  return {
    program: process.execPath,
    args: ['-e', code],
    ...extra,
  };
}

test('captures stdout, stderr and the exit status', async () => {
  const result = await runProcess(
    node(
      "process.stdout.write('out');process.stderr.write('err');process.exit(3)",
    ),
  );
  assert.equal(result.exitCode, 3);
  assert.equal(result.signal, null);
  assert.equal(result.stdout.toString(), 'out');
  assert.equal(result.stderr.toString(), 'err');
  assert.equal(result.timedOut, false);
  assert.equal(result.cancelled, false);
  assert.ok(result.durationMs >= 0);
});

test('stdin is piped only when supplied and is closed afterwards', async () => {
  const echoed = await runProcess(
    node(
      "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write(s.toUpperCase()))",
      { stdin: 'hello' },
    ),
  );
  assert.equal(echoed.stdout.toString(), 'HELLO');

  const noStdin = await runProcess(
    node(
      "process.stdin.on('end',()=>process.stdout.write('eof'));process.stdin.resume()",
    ),
  );
  assert.equal(noStdin.stdout.toString(), 'eof');
});

test('the program is never run through a shell', async () => {
  const result = await runProcess({
    program: '/bin/echo',
    args: ['a; echo HACKED', '$HOME', '`id`', '$(whoami)'],
  });
  assert.equal(
    result.stdout.toString().trim(),
    'a; echo HACKED $HOME `id` $(whoami)',
  );

  const args = await runProcess({
    program: process.execPath,
    args: [
      '-e',
      'process.stdout.write(JSON.stringify(process.argv.slice(1)))',
      'a b',
      'x"y',
      "c'd",
    ],
  });
  assert.deepEqual(JSON.parse(args.stdout.toString()), ['a b', 'x"y', "c'd"]);
});

test('a timeout kills the child and reports the signal', async () => {
  const result = await runProcess({
    ...node('setInterval(()=>{},1000)'),
    timeoutMs: 250,
  });
  assert.equal(result.timedOut, true);
  assert.equal(result.cancelled, false);
  assert.equal(result.exitCode, null);
  assert.equal(result.signal, 'SIGKILL');
  assert.ok(result.durationMs < 5000);
});

test('a timeout kills grandchildren that inherited the pipes', async () => {
  const started = Date.now();
  const result = await runProcess({
    ...node(
      "const{spawn}=require('node:child_process');spawn('sleep',['30'],{stdio:'inherit'});setInterval(()=>{},1000)",
    ),
    timeoutMs: 400,
  });
  assert.equal(result.timedOut, true);
  assert.ok(
    Date.now() - started < 8000,
    `runner must return promptly, took ${Date.now() - started}ms`,
  );
});

test('output caps are enforced while the pipe keeps draining', async () => {
  const result = await runProcess({
    ...node("for(let i=0;i<2000;i++)process.stdout.write('x'.repeat(200))"),
    maxStdoutBytes: 512,
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout.length, 512);
  assert.equal(result.stdoutExceeded, true);
  assert.equal(result.stderrExceeded, false);

  const stderr = await runProcess({
    ...node("process.stderr.write('e'.repeat(5000))"),
    maxStderrBytes: 128,
  });
  assert.equal(stderr.stderr.length, 128);
  assert.equal(stderr.stderrExceeded, true);
});

test('abort cancellation kills the child', async () => {
  const controller = new AbortController();
  const pending = runProcess(
    node('setInterval(()=>{},1000)'),
    { signal: controller.signal },
  );
  setTimeout(() => controller.abort(), 100);
  const result = await pending;
  assert.equal(result.cancelled, true);
  assert.equal(result.timedOut, false);
  assert.equal(result.signal, 'SIGKILL');
});

test('a child that cannot start rejects', async () => {
  await assert.rejects(
    runProcess({ program: '/definitely/not/a/program', args: [] }),
    (error) =>
      error instanceof ProcessError &&
      error.message.startsWith('Failed to start /definitely/not/a/program'),
  );
});

test('environment and working directory are honoured', async () => {
  const result = await runProcess(
    node(
      "process.stdout.write(JSON.stringify({foo:process.env.FOO,gone:process.env.GONE,cwd:process.cwd()}))",
      { env: { FOO: 'bar', GONE: undefined }, cwd: '/tmp' },
    ),
  );
  const parsed = JSON.parse(result.stdout.toString());
  assert.equal(parsed.foo, 'bar');
  assert.equal(parsed.gone, undefined);
  assert.equal(parsed.cwd, '/tmp');
});

test('binary output is preserved in the raw buffer', async () => {
  const result = await runProcess(
    node('process.stdout.write(Buffer.from([0,1,2,255]))'),
  );
  assert.deepEqual([...result.stdout], [0, 1, 2, 255]);
});

test('secrets and credential shapes are redacted from display text', async () => {
  const secret = 'sup3r.secret*value';
  const code = [
    `const secret=${JSON.stringify(secret)};`,
    "process.stdout.write('token is '+secret+'\\n');",
    "process.stdout.write('url https://user:pass@example.com/x?token=abc123&y=1\\n');",
    "process.stdout.write('Authorization: Bearer bearer-token-1\\n');",
    'process.stdout.write(\'{"password":"hunter2","ok":true}\\n\');',
    "process.stderr.write('password: hunter2\\n');",
  ].join('');
  const result = await runProcess(node(code, { secrets: [secret] }));

  for (const text of [result.redactedStdout, result.redactedStderr]) {
    assert.doesNotMatch(text, /sup3r\.secret\*value/);
    assert.doesNotMatch(text, /abc123/);
    assert.doesNotMatch(text, /bearer-token-1/);
    assert.doesNotMatch(text, /hunter2/);
    assert.doesNotMatch(text, /user:pass@/);
    assert.match(text, /\[REDACTED\]/);
  }

  // Raw bytes stay available to internal callers that must parse output.
  assert.match(result.stdout.toString(), /sup3r\.secret\*value/);
  assert.match(result.stdout.toString(), /abc123/);
});

test('redactSecrets handles regex metacharacters and empty input', () => {
  assert.equal(
    redactSecrets('a+b(c)[d] {e} ^f$', ['a+b(c)[d] {e} ^f$']),
    '[REDACTED]',
  );
  assert.equal(redactSecrets('nothing to hide', []), 'nothing to hide');
  assert.equal(redactSecrets('', ['x']), '');
});

test('process diagnostics are gated by CLASHTUI_DIAGNOSTIC and redacted', async () => {
  const secret = 'diagnostic-secret';
  const result = await runProcess(
    node(`process.stdout.write('Bearer-looking ${secret} https://x/y?token=${secret}')`, {
      secrets: [secret],
    }),
  );

  assert.equal(processDiagnostic(result, {}), '');
  const diagnostic = processDiagnostic(result, { CLASHTUI_DIAGNOSTIC: '1' });
  assert.match(diagnostic, /^\nstdout:\n/);
  assert.doesNotMatch(diagnostic, new RegExp(secret));
  assert.match(diagnostic, /\[REDACTED\]/);
});

test('a timeout does not leave the direct child alive', async () => {
  const result = await runProcess({
    ...node("process.stdout.write(String(process.pid));setInterval(()=>{},1000)"),
    timeoutMs: 200,
  });
  const pid = Number(result.stdout.toString());
  assert.ok(Number.isInteger(pid) && pid > 1);
  let alive = true;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      process.kill(pid, 0);
      await new Promise((resolve) => setTimeout(resolve, 25));
    } catch {
      alive = false;
      break;
    }
  }
  assert.equal(alive, false, `pid ${pid} still alive after timeout`);
});
