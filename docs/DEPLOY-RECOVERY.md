# Locked deployment and recovery outcomes

Implementation: `packages/clashtui/src/extensions/deploy.ts` (transaction) and
`packages/clashtui/src/config/lock.ts` (the cross-process lock). This is the
TypeScript port of `extensions::deploy::deploy_locked_bytes`.

## Preconditions

The **caller** acquires the config-apply lock before preparing the candidate
and holds it through:

1. candidate preparation (provider refresh / no-provider inlining),
2. validation and commit,
3. reload + health check,
4. the DB persistence callback (and, in production, the snapshot record).

The lock and the DB lock are separate; lock order is **config first, DB
second** (see `LOCK-CONTRACT.md`). The deploy transaction itself does not take
or re-acquire the lock.

`expectedLive` is the live bytes captured right after the lock was acquired
(`ConfigLock.initialLive`). It detects a writer that ignores the lock during
candidate preparation.

## Transaction

| Step | Failure behavior |
| --- | --- |
| Resolve symlinked live path, create parent | `failed_unchanged` |
| Read old bytes + mode (missing = first install) | `failed_unchanged` |
| `expectedLive` conflict check | `failed_unchanged`; nothing written |
| Private temp `.clashtui-candidate-<pid>-<rand>.<ext>` (0600, fsync) | `failed_unchanged`; temp removed |
| Injected `check` on the temp file (core `-t`/`check`) | `failed_unchanged`; temp removed |
| Private backup `<live>.bak` (0600, atomic) when old exists | `failed_unchanged`; live untouched |
| Re-read old immediately before rename | `failed_unchanged`; backup kept if written |
| Atomic commit: chmod temp to old mode (0644 first install), rename, fsync parent | `failed_unchanged`; rename is atomic on POSIX |
| Injected `reload(target)` + `health(fingerprint)` | rollback + status below |
| Injected `persist()` (DB update) | rollback + status below |
| Success | `applied_confirmed` / `applied_unconfirmed` |

`reload` receives the **original** (possibly symlinked) live path; the file
operations use the resolved target. The backup is stored next to the resolved
target.

## Statuses

| Status | Meaning |
| --- | --- |
| `applied_confirmed` | commit + reload OK and comparable `/configs` fields matched |
| `applied_unconfirmed` | commit + reload OK; the switch could not be independently confirmed |
| `failed_unchanged` | candidate never became live; disk, runtime and DB untouched |
| `failed_disk_restored_runtime_unknown` | old file restored and reloaded, but full runtime equality cannot be proven (field match is limited evidence) |
| `failed_recovery_required` | recovery incomplete; manual action may be needed; never claim a successful rollback |

The failure text is stable and safe to show (no config values):

```
config apply failed [failed_disk_restored_runtime_unknown]: reload failed: ...
  disk: previous config restored; runtime: reloaded old config, full state unknown (field match: yes (limited)); db: unchanged
  backup kept at /path/config.yaml.bak
```

```
config apply failed [failed_recovery_required]: reload failed: ...
  disk restored: yes; runtime reload: NOT ok; db: unchanged
  backup kept at /path/config.yaml.bak (manual recovery may be needed)
```

`failed_unchanged` prints `disk: unchanged; runtime: unchanged; db: unchanged`.

## Rollback

- **Old config exists**: restore old bytes + permission mode via temp + atomic
  rename; reload the old config; probe health with the old fingerprint. If the
  reload fails → `failed_recovery_required`. If it succeeds but the field match
  is absent → `failed_disk_restored_runtime_unknown` with
  `runtimeFieldsConfirmed: false`.
- **First install**: there is no old config to reload. The candidate file is
  removed; the running core may still run the candidate until restarted. The
  status is `failed_recovery_required` unless the candidate never became live.
- The `.bak` is intentionally kept after both success and failure as a
  rollback point. It is a full private copy (0600) of the old config and may
  contain subscription credentials; do not publish it.
- The DB is updated only after a confirmed reload. If persistence fails, the
  transaction rolls back the live config and reports
  `database update failed after the new config was live: …`.

## Manual recovery

1. Read the status and the backup path from the error.
2. Compare `<live>` with `<live>.bak` (the backup is the last committed old
   config).
3. Restore with a private temp + rename (or `cp` followed by a service
   restart); do not truncate the live file in place.
4. Reload/restart the core, then verify `/version` and `/configs`.
5. Keep the backup until the running state is confirmed.

A `failed_unchanged` with a backup means a concurrent writer ignored the lock:
the live file holds that writer's content, and the backup is the transaction's
pre-write snapshot. Do not delete either blindly.

## Limitations

- Conflict detection is best effort: a writer can still modify the file in the
  microseconds between the final check and `rename(2)`.
- File owner is not preserved (mode is); the config directory must be writable
  by the invoking user.
- The transaction does not perform HTTP itself; reload/health are injected
  callbacks. The production controller client is task 3.5's scope.
- POSIX `rename` is atomic; the Windows fallback is out of scope for the
  Linux-first target.

## Tests

`packages/clashtui/test/deploy.test.mjs` covers success, unconfirmed switch,
pre-transaction and mid-transaction conflicts, pre-check failure, reload
failure, rollback failure, health failure, persistence failure, first install,
backup failure, symlinked targets, fingerprint matching, and an end-to-end run
with a fake core process and a fake reload service.

## V2 generation publication and journal recovery

Implementation: `packages/clashtui/src/application/generation.ts`,
`journal.ts`, `publish.ts`, `recovery.ts`, `runtime.ts`. The legacy transaction
above is unchanged for legacy-format instances. The v2 path publishes an
immutable **generation** and reuses the same pre-check/reload/health callbacks
(`createMihomoCallbacks`) through `createMihomoPublishRuntime`; it does not
carry a second reload implementation.

### Commit sequence and commit point

1. Verify the authoritative revision, the generation manifest/digest and the
   `runtime/current` pointer against the values captured at preparation.
2. Write + fsync a private journal (`transactions/<operation-id>.json`) with
   the previous revision, previous pointer target, target generation, operation
   ID, planned service action and a `0600` copy of the previous state.
3. Run the core pre-check on the generation's `config.yaml`.
4. Record the `publishing` phase, then atomically switch `runtime/current` to
   the generation via a temporary symlink + rename.
5. Reload (or, when explicitly allowed, restart), then probe runtime health.
6. Atomically replace `state/current.json` — **the commit point**. A directory
   fsync failure after this rename is a durability warning: the new state is
   visible and is never reported as "not written".
7. Mark the journal committed, clear the journal/backup, save the result.

The `.bak` backup used by the legacy path is not created for generations; the
journal's private state copy and the immutable generation are the recovery
material. Generations are device-immutable: a manifest is written last and an
existing generation ID is refused.

### Publication outcomes

| Outcome | Meaning | Persisted apply state |
| --- | --- | --- |
| `applied_confirmed` | pointer switched, reload OK, comparable fields matched | `applied` |
| `applied_unconfirmed` | pointer switched, reload OK, switch not independently confirmed | `unconfirmed` (with `matchedFields`) |
| `saved_pending_start` | core was stopped; pointer prepared for the next start, no reload | `saved_pending_start` |
| `pending_restart` | automatic refresh needs a restart; pointer/active config untouched | `pending_restart` |
| `failed_unchanged` | nothing became live (pre-check, restart not confirmed, conflict) | unchanged |
| `failed_disk_restored_runtime_unknown` | pointer restored and old config reload attempted; full runtime equality is unproven | unchanged |
| `failed_recovery_required` | pointer/state could not be reconciled; manual action needed | unchanged or `recovery_required` |

A generation prepared without applying is recorded through
`recordSavedGeneration` as apply state `saved`; the pointer and core stay
untouched. `pending_restart` and `saved_pending_start` are durable states, not
failures, but they are not "the new config is running" either.

**Limited evidence.** `applied_confirmed` means the core's `/configs` reported
the same `mode`/`mixed-port`/`port`/`socks-port` values as the candidate. That
is a bounded field comparison, **not** proof that the whole configuration is
identical. `applied_unconfirmed` is displayed as "committed, runtime pending
verification", never as a full success. A stopped core confirms nothing.

### Startup reconciliation

`recoverOnStartup` holds the daemon singleton (the caller must already hold it)
and takes the publish/state locks:

| Evidence | Disposition | Action |
| --- | --- | --- |
| `state.lastCommittedOperationId` equals the journal's operation | `committed` | rebuild the result from state, clear journal; never re-run work |
| phase `prepared`, pointer unchanged | `interrupted` | clear journal, mark the operation interrupted |
| phase `publishing`, pointer unchanged | `interrupted` | clear journal, mark interrupted |
| phase `publishing`, pointer moved | `restored` | restore the previous pointer, reload the old config if the core runs, mark interrupted |
| phase `committed` but state does not record it | `recovery_required` | keep material, mark the profile `recovery_required` |
| pointer restore fails / target invalid | `recovery_required` | keep journal, mark the profile, block writes |
| state missing | `recovery_required` | never guess |

Recovery never downloads, runs a script, switches a generation, restarts the
core or invokes the pre-check. A `recovery_required` gate rejects every further
business write (`RecoveryRequiredError`); read-only queries and the currently
running proxy stay available. Pending operation records are reconciled on the
same startup: a pending record whose ID is the committed operation is rebuilt
from the commit point; every other pending record becomes `interrupted`.

### Evidence map

| Boundary / outcome | Test |
| --- | --- |
| pre-check failure, pointer conflict, revision conflict | `test/publish.test.mjs` |
| reload failure → restored / unrecoverable | `test/publish.test.mjs` |
| state commit failure → pointer rollback | `test/publish.test.mjs` |
| post-commit durability warning | `test/publish.test.mjs`, `test/atomic.test.mjs` |
| stopped core → `saved_pending_start` | `test/apply-state.test.mjs` |
| automatic restart → `pending_restart` | `test/apply-state.test.mjs` |
| saved-but-not-applied | `test/apply-state.test.mjs` |
| crash before journal / before and after the pointer / before and after the state commit / before journal clear | `test/publish-crash.test.mjs` (SIGKILL child) |
| unrecoverable journal, gate block, result-save rebuild | `test/recovery.test.mjs` |
