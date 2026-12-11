# Config lock contract

The TypeScript port shares the Rust binary's cross-process configuration lock.
Both implementations use the same lock file and the same `flock(2)` protocol,
so a Rust process and a TypeScript process exclude each other.

Implementation: `packages/clashtui/src/config/lock.ts`.

## Lock file

- Path: `<effective-live-config>.lock` (for example
  `~/.config/clashtui/mihomo-config/config.yaml.lock`).
- The live config path is resolved only if it is a **symlinked file**; parent
  directories are not canonicalized, matching the Rust `effective_target`.
- The lock file is **never deleted**. Unlinking a locked file lets a second
  process lock a different inode, which silently breaks mutual exclusion.
- The contents (`pid=<pid>`) are diagnostic only. The `flock` is what provides
  exclusion; do not delete a lock file while its holder is alive.

## Acquisition

- Exclusive `flock` with a 30 s wait budget (the Rust `LOCK_TIMEOUT`), on the
  lock file.
- The Node process cannot call `flock(2)` directly, so it opens the lock file
  itself and passes that descriptor to a short-lived `flock -x 9` helper as
  child fd 9. The helper blocks until it acquires the lock; the parent enforces
  the wait budget and kills it at timeout. This uses options available in both
  util-linux and BusyBox `flock`. Since `flock` operates on the shared open file
  description, when the helper exits the lock **remains held by the Node
  process's descriptor**. A zero wait budget uses `flock -x -n 9` for one
  immediate attempt, without waiting.
- After a successful acquisition the adapter writes `pid=<pid>` to the lock
  file (best-effort, diagnostic only) and captures the live config bytes for
  the deploy transaction's concurrent-write check.
- If the `flock` utility is missing, acquisition fails closed. A mutating
  operation must not run without the lock; read-only commands never call this
  adapter and may continue.
- Timeout text:
  `timed out after 30s waiting for the config apply lock <path> (owner: pid=…, diagnostic only). Another clashtui / mihomo-cli operation is still running. Wait for it to finish; do NOT delete the lock file while its holder is alive.`

## Inherited lock (parent → child)

A parent that already holds the lock (for example the shell `mihomo-cli`
helper) hands it to a child via:

```
CLASHTUI_LOCK_HELD=1
CLASHTUI_LOCK_PATH=<lock path>
fd 9               # the locked open file description
```

The child must not re-lock the same file (it would deadlock against its own
parent). Instead it validates, and any failure refuses to skip locking:

1. `CLASHTUI_LOCK_PATH` is non-empty and canonicalizes to the lock path the
   child would use.
2. `fstat(9)` succeeds and its `dev`/`ino` match the lock file.
3. `flock -x -n 9` succeeds — the shared open file description really holds the
   lock. If another process holds it, validation fails.
4. If the `flock` utility is missing, the child fails closed.

Forged/mismatched handles (flag without fd, wrong path, wrong file, correct
file but unlocked and contended) are rejected with
`... Refusing to skip locking`. The validation is not a best-effort hint.

## Handoff (child → grandchild)

`ConfigLock.handoff()` returns the protocol environment and a stdio array whose
index 9 is the lock descriptor. The caller replaces indices 0–2 with the
child's stdio, e.g.:

```ts
const handoff = lock.handoff();
const stdio = [...handoff.stdio];
stdio[0] = 'ignore';
stdio[1] = 'pipe';
stdio[2] = 'pipe';
spawn('clashtui-mihomo', ['profile', 'select', '-n', 'real'], {
  env: { ...process.env, ...handoff.env },
  stdio,
});
```

An inherited lock (`owned === false`) is owned by the parent; `release()` is a
no-op and the descriptor is not closed.

## Ordering

The config/deployment lock is taken **before** the state-database lock and is
held through candidate preparation, validation, backup, atomic commit, reload,
health check, the DB persistence callback and the snapshot record. Release the
DB lock before the config lock. A pure DB mutation takes only the DB lock and
never waits for the config lock.

The database lock is a separate `flock` on `<clashtui.db>.lock`
(`StateStore`, `src/config/state.ts`):

- same 30 s budget and never-deleted lock file;
- it does **not** use the inherited-lock protocol — a clashtui process that
  inherited the config lock still takes the DB lock itself;
- timeout text: `timed out waiting for the database lock <db>.lock. Another
  clashtui process is updating the profile database.`

## Verification

`packages/clashtui/test/lock.test.mjs` covers contention, timeout diagnostics,
missing utility, inherited/handoff cases and forged handles. The former
cross-binary check against the Rust executable was removed together with the
Rust tree after the cutover; the lock file and flock protocol are unchanged.

## Instance locks (v2 management daemon)

The v2 instance adds three stable lock files below `<instance>/locks/`. They
are never generation-scoped and are never deleted. Implementation:
`packages/clashtui/src/config/publish-lock.ts`.

| Lock | File | Lifetime / order |
|---|---|---|
| Daemon singleton | `daemon.lock` | held for the daemon's whole lifetime |
| Publish gate | `publish.lock` | taken **first**, held through the whole publish |
| Authoritative state | `state.lock` | taken **second**, released before the publish gate |

- **Singleton.** `acquireSingletonLock` is a non-blocking-with-timeout exclusive
  `flock`. A PID file or an existing socket is never evidence that a daemon is
  alive; the flock is. Only the singleton holder may judge and reclaim a stale
  control socket (`reclaimStaleSocket`), and it removes nothing that is not a
  Unix socket.
- **Order.** `acquireStateLock` refuses to run unless this process holds the
  publish gate for the same directory (`LockOrderError`). The order is
  `publish → state`. Read-only recovery that cannot publish may use the
  explicitly named `allowWithoutPublish` escape hatch; it is not implicit.
- **Stability.** The publish lock name does not change with the generation, so
  two publishes of different generations still exclude each other.
- **Failure.** Missing `flock` fails closed for all three locks. Timeouts name
  the contended lock and the action to take (wait or investigate); they never
  suggest deleting the lock file.
- **Scope.** The legacy `<live-config>.lock` config/deploy lock and the
  `<clashtui.db>.lock` database lock above are unchanged and still follow the
  inherited-fd protocol. The v2 publish path uses `publish → state` and does
  not take the legacy database lock; the migration importer keeps using the
  legacy live-file lock protocol while reading the old directory.

Verification: `packages/clashtui/test/lock.test.mjs` (legacy protocol) and
`packages/clashtui/test/publish-lock.test.mjs` (singleton, order, contention,
missing utility, stale socket, handoff environment).
