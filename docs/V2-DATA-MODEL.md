# V2 data model

The managed instance storage introduced by
`openspec/changes/add-mihomo-management-daemon/` (tasks 1.2–1.4) is
**independent of the legacy layout** in [STORAGE-LAYOUT.md](STORAGE-LAYOUT.md):
the two formats are not readable by each other's binaries. The authoritative
`state/current.json` remains schema v2; `instance.json` has its own version and
new setup writes schema v3 to record the selected service backend. The parser
continues to read existing schema-v2 native instance records. A managed
instance is created only through explicit setup; nothing converts a legacy
directory implicitly.

Implementation: `packages/clashtui/src/config/ids.ts`,
`src/config/json.ts`, `src/config/instance.ts`, `src/config/state-v2.ts`,
`src/operations/`. Protocol: [DAEMON-PROTOCOL.md](DAEMON-PROTOCOL.md). Locks:
[LOCK-CONTRACT.md](LOCK-CONTRACT.md).

## Identifiers

| Kind | Format | Source |
|---|---|---|
| Instance | `inst_<24 lowercase hex>` | 96 random bits |
| Profile | `prof_<24 lowercase hex>` | 96 random bits |
| Generation | `gen_<24 lowercase hex>` | 96 random bits |
| Operation | `op_<16 hex epoch>_<24 hex nonce>` | epoch from handshake + random |
| Content asset | 64 lowercase hex | SHA-256 of the managed content |

IDs are random and **never derived** from a display name, IP, subscription URL
or credential: renaming a profile, changing its URL or switching airports must
not change schedules, history or lock identities. Display names may be changed
freely and are unique only for presentation.

Revisions are non-negative safe integers. A state revision advances on every
committed mutation; pure status polling never advances it. `state/current.json`
carries `lastCommittedOperationId`, which is the recovery anchor for a lost
operation result.

## Layout

```
<instance-root>/
  instance.json                          # schema v2/v3 (0600)
  state/current.json                     # authoritative state (0600)
  profiles/<profile-id>/
    sources/<revision>/                  # raw YAML + fetch metadata (never user settings)
    assets/                              # content-addressed script/mixin/plain overrides
  generations/<generation-id>/           # config.yaml + manifest.json + resources
  runtime/current                        # managed link; target must be in generations/
  bin/versions/<identity>/               # verified core binaries
  bin/current                            # managed link
  operations/                            # bounded records + epoch.json + lock
  transactions/                          # pre-commit journal / recovery material
  backups/migration/<id>/                # pre-migration snapshot, service state, plan
  locks/                                 # never-deleted flock files
  logs/                                  # size-capped logs
  run/                                   # fallback runtime dir (control.sock/token)
```

All paths are resolved with `resolveWithin(root, …)`: a segment must be a
single component, may not be absolute, may not contain `/`, `\`, NUL, `.` or
`..`, and the resolved path must stay inside the root. Profile/generation IDs
are validated before being used as path components. Escaping is rejected with
`V2PathError`; it is never "normalized" into the root.

### Permissions

| Object | Mode |
|---|---|
| Instance root | `0700` recommended; owned by the instance user |
| Private directories (`state/`, `locks/`, `run/`, `operations/`, …) | `0700` |
| `instance.json`, `state/current.json`, records, assets, journals, token | `0600` |
| Control socket | `0600` (and its runtime directory `0700`) |
| Lock files | regular files in a `0700` directory; contents are diagnostic |

`assertPrivateDir` verifies the directory is not a symlink, is owned by the
expected uid and has no group/other permission bits. Existing directories are
verified, never silently chmodded. The control socket path must fit in 107
bytes; a longer path is an explicit startup error.

### Runtime directory

`$XDG_RUNTIME_DIR/clashtui/<instance-id>/` when `XDG_RUNTIME_DIR` is an
absolute path; otherwise `<instance-root>/run/`. An empty or relative
`XDG_RUNTIME_DIR` is invalid per the XDG spec and is treated as unavailable.
The resolved directory contains `control.sock` and `control.token`.

## `instance.json`

```json
{
  "schemaVersion": 3,
  "instanceId": "inst_0123456789abcdef01234567",
  "user": "ubuntu",
  "backend": "external",
  "services": { "manager": "clashtui-manager", "core": "clashtui-mihomo" },
  "endpoints": { "controller": "127.0.0.1:19090", "mixedPort": 7890 },
  "createdAt": "2026-11-29T12:00:00.000Z"
}
```

Validation rules:

- New setup writes instance schema `3`. The parser continues to read schema-v2
  instances with their original native backends; unknown versions are rejected
  with "unsupported instance schema version" (no guessing, no downgrade).
- Unknown keys are rejected. So are wrong types, duplicate/invalid IDs, a
  non-canonical timestamp and a blank user.
- Schema-v2 `backend` is `systemd` or `openrc`. Schema-v3 also accepts
  `external`, which means interactive `clashtui` starts a detached manager/core
  pair on demand, while the environment's startup entry may call
  `clashtui service run --instance=<DIR>` to restore it after reboot. Native
  backends keep their independent units. In either
  schema, `services.manager` and `services.core` must be **distinct** fixed
  names.
- `endpoints.controller` must be loopback (`127.0.0.1`, `localhost` or `[::1]`)
  with a port in 1..65535. `0.0.0.0` and other interfaces are rejected.
  `mixedPort` is 0..65535 (`0` disables the inbound).
- Credentials never appear here; they live in private files.

## `state/current.json`

The single authoritative description of the instance. There is no second file
with a competing copy of these fields; a publish commits this file atomically.

```json
{
  "schemaVersion": 2,
  "revision": 42,
  "activeProfileId": "prof_0123456789abcdef01234567",
  "activeGenerationId": "gen_0123456789abcdef01234567",
  "lastCommittedOperationId": "op_9f3c1d2e4b5a6978_a1b2c3d4e5f60718293a4b5c",
  "updatedAt": "2026-11-29T12:00:00.000Z",
  "profiles": {
    "prof_0123456789abcdef01234567": {
      "profileId": "prof_0123456789abcdef01234567",
      "name": "alpha",
      "source": { "kind": "url", "fingerprint": "<64 hex>" },
      "sourceRevision": 3,
      "override": { "kind": "script", "assetId": "<64 hex>" },
      "settings": { "mixed-port": 7891 },
      "selections": { "PROXY": "alpha-node-1" },
      "schedule": {
        "enabled": true,
        "intervalSeconds": 21600,
        "nextDueAt": "2026-11-29T17:00:02.000Z",
        "lastAttemptAt": "2026-11-29T11:00:00.000Z",
        "lastSuccessAt": "2026-11-29T11:00:02.000Z",
        "failureCount": 0
      },
      "metadata": {
        "quota": { "usedBytes": null, "totalBytes": null, "expiresAt": null },
        "fetchedAt": "2026-11-29T11:00:02.000Z",
        "etag": "\"abc\"",
        "lastModified": null,
        "lastApplyAt": "2026-11-29T11:00:03.000Z"
      },
      "saved": { "generationId": "gen_0123456789abcdef01234567", "revision": 3 },
      "apply": {
        "kind": "applied",
        "generationId": "gen_0123456789abcdef01234567",
        "appliedAt": "2026-11-29T11:00:03.000Z"
      }
    }
  }
}
```

Rules:

- Unknown schema versions, unknown keys, malformed values and referential
  mismatches (a profile key that differs from `profileId`, an active profile
  that is not in `profiles`, an active generation without an applied state)
  are rejected.
- The source descriptor stores **no URL**: only `kind` and a SHA-256
  fingerprint. The URL/path and fetch metadata live under
  `profiles/<id>/sources/<revision>/`.
- `settings` is sparse and JSON-only (≤ 64 KiB, depth ≤ 8). A key that is
  absent means "follow the profile"; "restore to follow profile" deletes the
  key rather than writing a fabricated default. Instance-managed keys
  (`external-controller`, `secret`, `authentication`) are **rejected**.
- `selections` maps a proxy-group ID to an explicitly saved node/provider
  (≤ 512 entries). An automatic group cannot be represented as manually
  selectable.
- `schedule.intervalSeconds` is 300..604800 (5 minutes … 7 days) when enabled.
  A disabled schedule must not carry `nextDueAt`; it may retain the configured
  interval for display. A missing due time means "not started yet", which is
  distinct from "due now". Remote imports default to 21600 seconds, local file
  profiles to disabled. `failureCount` drives bounded retry backoff (1, 2, 4 …
  minutes, capped at one hour) and never changes `intervalSeconds`; a successful
  fetch resets it and schedules the next run from that success.
- Quota fields use `null` for **unknown**. Missing quota is never parsed as
  zero.
- Six apply states: `saved`, `applied`, `saved_pending_start`,
  `pending_restart`, `unconfirmed`, `recovery_required`. A failure is not a
  persisted apply state: the previous state stays and the failure is recorded
  in the operation log. `unconfirmed` means "committed, runtime verification
  pending"; it must not be shown as fully applied.

## Operation records

`operations/epoch.json` (schema 1):

```json
{
  "schemaVersion": 1,
  "epoch": "9f3c1d2e4b5a6978",
  "retired": ["1a2b3c4d5e6f7081"],
  "rotatedAt": "2026-11-29T12:00:00.000Z"
}
```

`operations/<operation-id>.json` (schema 1) stores: `operationId`, `epoch`,
`requestDigest`, `kind`, `subject`, `state`, `stage`, `acceptedAt`,
`updatedAt`, `finishedAt`, `result`, `error`, `retryOf`.

- `requestDigest` is SHA-256 over canonical (sorted-key) JSON of
  `{kind, params, expectedRevision, subject}`. The parameters are **not**
  stored, so a subscription token or controller secret never reaches the
  operation log. Same ID + same digest is idempotent; same ID + different
  digest is `operation_conflict`.
- Terminal states require `finishedAt` and no stage; pending states require
  `finishedAt: null`. Terminal records are immutable.
- `result` is JSON, ≤ 64 KiB. `error.code` is a lowercase stable code and
  `error.message` is ≤ 2048 characters.
- Retention: completed records ≤ 1000 or 10 MiB total, oldest first. Pending
  records and unresolved journals are never pruned. Retired epochs ≤ 64; an ID
  from a dropped epoch is refused with `epoch_mismatch`, not executed. An ID
  from a retained retired epoch without a record yields `outcome_unknown`.
- Recovery: `recoverFromCommit` reads authoritative state and only accepts the
  operation that `lastCommittedOperationId` names. It rebuilds a terminal
  record (`kind` preserved when a partial record exists) and never re-runs the
  operation, re-downloads, runs a script or rolls back a committed state.

## Read and write semantics

- **Reads never initialize.** `readInstance` and `readStateV2` return
  `undefined` for a missing file and create no directory or file. The
  epoch registry is created only by an explicit mutating call
  (`ensureEpoch`/`accept`/`prune`), never by `epoch()`/`query()`.
- **Writes are atomic** (private temp file, fsync, rename, directory fsync).
  A failure before the rename leaves the old file untouched. A directory-fsync
  failure after the rename is a *durability warning*: the new bytes are
  visible and must not be reported as "not written".
- A corrupt file is reported (with its path) and never silently reset.

## Error classes

| Class | Raised by | Meaning |
|---|---|---|
| `JsonShapeError` | `src/config/json.ts` | wrong JSON shape/type/unknown key |
| `InstanceError` | instance read/parse | unreadable/malformed or unsupported `instance.json` |
| `StateV2Error` | state read/parse | unreadable/malformed or unsupported state |
| `V2PathError` | path/private-dir helpers | escape, non-absolute root, bad mode/owner, socket too long |
| `OperationFailure` (`code`) | operation store | `operation_conflict`, `outcome_unknown`, `epoch_mismatch`, `invalid_operation_id`, `operation_not_found`, `invalid_transition`, `not_committed`, `storage_corrupt`, `storage_failed` |
| `AtomicWriteError` | atomic write | failed before the commit point; target unchanged |
| `LockError` / `LockOrderError` | locks | contention, missing `flock`, invalid inherited handle, publish-before-state violation |

The IPC mapping of these codes is in
[DAEMON-PROTOCOL.md](DAEMON-PROTOCOL.md#error-codes).

## Verification

- `test/state-v2.test.mjs` — IDs, revisions, instance/state round-trip and
  rejection paths, private directories, path escapes, runtime dir and socket
  limit, no-initialize reads.
- `test/operations.test.mjs` — acceptance persistence, dedup/conflict, epochs
  and `outcome_unknown`, lifecycle immutability, paging, retention with pending
  protection, result recovery from the commit point, corrupt record reporting.
- `test/publish-lock.test.mjs` — singleton, publish → state order, missing
  `flock`, stale socket.
- `test/atomic.test.mjs` — pre-commit failure vs post-commit durability warning.
- `test/fixtures-two-airports.test.mjs` — the fixed two-airport fixture
  (`tests/fixtures/two-airports/`) that later generation tests consume.
