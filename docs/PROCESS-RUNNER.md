# Process runner rules

Shared subprocess adapter: `packages/clashtui/src/config/process.ts`
(port of `extensions::process` plus the command helper's diagnostic gate).

## Execution

- **Shell-free.** The program and every argument are separate array elements;
  no shell parses the command line. `sh -c`, string commands and shell
  expansions are not supported. Callers that need a user-configured command
  string are responsible for parsing/splitting it explicitly, never for
  handing it to a shell implicitly.
- **stdin** is `/dev/null` unless `stdin` bytes are supplied; supplied bytes
  are written asynchronously and closed so a child that does not read cannot
  block the runner.
- **Environment** is inherited; the `env` option merges over it and
  `undefined` removes a variable.
- **cwd** is inherited unless supplied.
- **Process group.** On POSIX the child is started detached (`setsid`-style
  process group) so a timeout or abort can `SIGKILL` the whole tree, not just
  the direct child. The direct child is always reaped. Windows uses a direct
  kill (no portable tree kill).

## Output and limits

- stdout and stderr are drained concurrently and independently.
- At most `maxStdoutBytes` / `maxStderrBytes` (default 1 MiB each) are kept;
  reading continues so a chatty child cannot deadlock on a full pipe.
  `stdoutExceeded` / `stderrExceeded` report truncation.
- After the direct child exits, the runner waits up to 2 s for the pipes to
  close. A grandchild that escaped the process group must not turn a bounded
  command into an unbounded hang: the streams are destroyed, partial bytes are
  discarded and the corresponding `exceeded` flag is set (same as Rust).
- The raw buffers are returned for internal parsing; they are not logged.

## Timeout and cancellation

- `timeoutMs` defaults to 30 s. On expiry the process tree gets `SIGKILL`, the
  result has `timedOut: true` and the exit signal is normally `SIGKILL`.
- An `AbortSignal` cancels the same way and sets `cancelled: true`.
- A non-zero exit is a normal result (`exitCode`/`signal`); the caller decides
  whether it is an error. Only a spawn failure rejects (`ProcessError`).
- `durationMs` measures the run for diagnostics.

## Secret redaction

Captured output is exposed twice:

- `stdout` / `stderr`: raw bytes, for parsing (JSON config, exit diagnostics).
- `redactedStdout` / `redactedStderr`: display text.

Redaction applies, in order:

1. Every value passed in `secrets` (literal replacement, longest first).
2. URL userinfo: `scheme://user:pass@host` → `scheme://[REDACTED]@host`.
3. Query parameters named `token`, `access_token`, `api_key`, `apikey`,
   `key`, `secret`, `password`, `passwd`, `auth`, `signature`, `sig`.
4. `Authorization` / `Proxy-Authorization` Bearer or Basic credentials.
5. JSON fields named `token`, `access_token`, `api_key`, `apikey`, `secret`,
   `password`, `passwd`.
6. Plain `token:` / `secret:` / `password:` / `passwd:` / `uuid:` / `psk:` /
   `key=` style assignments.

This is a defense-in-depth helper, not a guarantee: a credential embedded in a
path segment, an unknown field name, or a secret the caller did not pass in
`secrets` can survive. Never log raw buffers.

`processDiagnostic(result)` mirrors the Rust `CLASHTUI_DIAGNOSTIC` gate: it
returns an empty string unless that environment variable is set, and the text
it returns is the **redacted** form.

## Typical uses

- Core validation: `mihomo -t -d <config-dir> -f <candidate>`, 30 s,
  output caps, secret list = subscription URLs/tokens.
- Extension hooks: `node <script.mjs>` with one argument, config JSON on
  stdin, JSON on stdout, 5 s (configured) timeout, 4 MiB cap.
- Service commands: `systemctl`/`rc-service`/`sudo` with fixed argument
  arrays, 60 s and 1 MiB in the Rust command helper.

Tests: `packages/clashtui/test/process.test.mjs`.
