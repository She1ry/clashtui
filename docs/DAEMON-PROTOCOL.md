# Daemon protocol (v1)

Status: **contract for the management daemon**. The operation-record, epoch
and revision semantics below are implemented in `src/operations/` and
`src/config/state-v2.ts`; the socket transport, routing and event streams are
implemented by tasks 3.1–3.5 of
`openspec/changes/add-mihomo-management-daemon/`. Until then no endpoint is
served and nothing in this document describes a live service.

Data files and permissions are specified in [V2-DATA-MODEL.md](V2-DATA-MODEL.md);
lock ownership in [LOCK-CONTRACT.md](LOCK-CONTRACT.md).

## Transport

- One **Unix domain socket** per instance: `control.sock` inside the instance
  runtime directory (`$XDG_RUNTIME_DIR/clashtui/<instance-id>/`, else
  `<instance>/run/`). There is **no TCP listener** and no TCP fallback.
- If the absolute socket path exceeds 107 bytes (Linux `sun_path`), startup
  fails with an explicit error. Permissions and the socket location are never
  relaxed to make a path fit.
- The runtime directory is `0700`; `control.sock` and `control.token` are
  `0600` and owned by the instance user.
- The wire format is HTTP/JSON with one JSON object per request and response.
  Bodies are limited to **4 MiB** by default; larger requests/responses are
  refused with `message_too_large` (they are not truncated).
- Authentication is a random per-instance token stored in the private
  `control.token`. The token is required on every request and is never echoed
  in a response or written to a log. Ordinary responses never contain the
  Mihomo `secret`.

Two daemons for one instance cannot run: the singleton `flock` in
`locks/daemon.lock` excludes a second process. A socket file is never treated
as evidence that a daemon is alive; only the singleton holder may remove a
stale socket.

## Handshake

Every connection starts with a handshake:

```json
{
  "protocol": 1,
  "capabilities": ["profiles.v1", "schedule.v1", "operations.v1", "observe.v1",
                   "exit-ip.fresh.v1"],
  "daemonVersion": "0.4.0",
  "instanceId": "inst_0123456789abcdef01234567",
  "stateRevision": 42,
  "operationEpoch": "9f3c1d2e4b5a6978"
}
```

- `protocol` is the **major** version. A client with a different major gets
  `protocol_mismatch` and must be upgraded; the daemon does not emulate an old
  protocol and never falls back to direct file writes.
- `capabilities` is additive within a major version. A client must ignore
  unknown capability names and must not assume a capability it did not see.
  `exit-ip.fresh.v1` means `GET /v1/app/ip?fresh=1` really measures instead of
  answering from the daemon cache; a client that wants to say “this run measured
  the exit” must require it and must not fall back to a cached answer.
- `stateRevision` is the current revision of `state/current.json`.
- `operationEpoch` is the persistent 16-hex epoch an operation ID must embed
  (see below). It rotates on daemon restart and during pruning.

## Envelope

One request, one response. Success:

```json
{ "ok": true, "protocol": 1, "revision": 42, "data": { } }
```

Failure:

```json
{
  "ok": false,
  "protocol": 1,
  "error": { "code": "revision_conflict", "message": "expected revision 41, current 42" }
}
```

- `revision` is present when the response carries state or changes it. Pure
  status polling does not advance the revision.
- `code` is a stable machine-readable string; `message` is human-readable and
  must not contain tokens, full subscription URLs or the controller secret.
- Mutating requests carry `operationId`, `expectedRevision` and the target
  object IDs. `expectedRevision` is compared with the authoritative state at
  the commit point; a mismatch returns `revision_conflict` and does not write.
- Transport failures and timeouts are **not** business outcomes. A client
  retries a query, never the mutation, with the same `operationId`.

### Error codes

| Code | Meaning | Client action |
|---|---|---|
| `unauthorized` | Missing/invalid token, or a connection from another OS user | Do not retry with guessed credentials; check ownership/permissions |
| `protocol_mismatch` | Major version or handshake mismatch | Upgrade the client; do not write state directly |
| `daemon_unavailable` | Socket missing, stale or unreachable | Report offline; do not fall back to disk writes |
| `revision_conflict` | `expectedRevision` is stale at commit | Re-read state and rebuild the request; the old request did nothing |
| `queue_full` | Commit queue (64) or preparation slots (2) are full | Back off and retry later |
| `needs_administration` | The operation needs a privilege the daemon does not have (`sudo -n` failed) | Run the displayed administrative step explicitly |
| `recovery_required` | An unresolved journal blocks mutations | Show recovery diagnostics; read-only queries stay available |
| `outcome_unknown` | The operation ID belongs to a retired epoch and has no record | Do not replay; start a new explicit operation |
| `operation_conflict` | Same operation ID, different request digest | Start a new operation ID |
| `epoch_mismatch` | Operation ID epoch is neither current nor retired | Re-handshake and start a new explicit operation |
| `invalid_operation_id` | Malformed operation ID | Client bug; do not retry |
| `operation_not_found` | No record for this ID in the current epoch | Treat as never accepted |
| `invalid_transition` | Illegal operation state/stage or patch | Client bug; do not retry |
| `not_committed` | Recovery requested for an ID that is not the commit point | Re-read state; do not invent an outcome |
| `storage_corrupt` | A state/record file failed strict parsing | Stop mutating; run diagnosis/restore from backup |
| `storage_failed` | A local write/lock failed | Retry the query; inspect the filesystem |
| `message_too_large` | Request/response above 4 MiB | Split the request or page the list |

`unauthorized`, `protocol_mismatch`, `daemon_unavailable`, `revision_conflict`,
`queue_full`, `needs_administration`, `recovery_required` and
`outcome_unknown` are required to be distinguishable: a client may not collapse
them into a generic failure or infer that a mutation happened.

Exit codes for the CLI that consumes this protocol are defined in
`design.md` §9 (0 success/accepted, 1 known business failure, 2 usage,
3 result-needs-verification, 4 permission/version/daemon unavailable). An exit
code alone never proves the change was applied; the envelope `state` does.

## Operations

An operation is accepted once and then queried by ID. Acceptance is persisted
(state `queued`) before the `ok` response is sent.

```json
{
  "operationId": "op_9f3c1d2e4b5a6978_a1b2c3d4e5f60718293a4b5c",
  "kind": "profile.apply",
  "subject": "prof_0123456789abcdef01234567",
  "state": "running",
  "stage": "validating",
  "acceptedAt": "2026-11-29T12:00:00.000Z",
  "updatedAt": "2026-11-29T12:00:03.000Z",
  "finishedAt": null,
  "result": null,
  "error": null
}
```

States: `queued`, `running`, `succeeded`, `completed_unconfirmed`, `failed`,
`cancelled`, `interrupted`, `recovery_required`.

Stages: `fetching`, `rendering`, `validating`, `applying`, `recovering`. A
stage is progress, never success. Terminal records are immutable.

Rules:

- **Same ID + same request digest** → the original record is returned
  (`state` unchanged); the work is not repeated.
- **Same ID + different request digest** → `operation_conflict`.
- **Retired epoch + no record** → `outcome_unknown`; never accepted as new
  work. Records that still exist remain queryable by their original ID.
- **Disconnect** does not cancel accepted work. Explicit cancel stops
  preparation; during commit/recovery it returns the finishing state instead
  of pretending to have stopped it.
- Result payloads are bounded (64 KiB). A result that cannot be written after
  the authoritative state committed is rebuilt from `lastCommittedOperationId`
  without re-running the operation or rolling back the commit.
- A client that never saw the acceptance response may query the ID. Only an
  explicitly new intent may generate a new ID.

Retention: completed records are bounded to **1000 records or 10 MiB**,
oldest-first. Pending records and unresolved journals are never pruned. Retired
epochs are bounded to the most recent 64.

## Paged queries and events

- List responses are paged (`limit`, `cursor`, `nextCursor`); the default page
  is 50, the maximum 200. An unknown cursor restarts from the newest record;
  it never silently skips records.
- Observers (connections, traffic, logs) subscribe explicitly. Without an
  observer the daemon performs no UI-only polling. Per-client event queues hold
  at most **256** items; a slow consumer is disconnected and may reconnect and
  query again. Queues are never unbounded.
- Progress is reported as a stage plus elapsed time; a percentage is shown only
  when a total is known.

## Non-goals

- No remote/network listener, no multi-user group access, no Web gateway.
- No request that downgrades to direct state-file mutation when the daemon is
  unavailable.
- No automatic daemon start from `status`, `help` or `doctor`.

## Application routes (`/v1/app/...`)

The daemon exposes a namespaced application surface in addition to the fixed
protocol endpoints:

- `GET /v1/app/profiles` and `/v1/app/profiles/<id>` for reads;
- `GET /v1/app/user-config` returns the strict desired YAML model, its
  SHA-256 digest, and reconciliation status. Subscription URLs and file source
  paths are redacted. `POST /v1/app/user-config` takes
  `{expectedDigest, config}` and atomically saves only when the digest still
  matches; it returns `state: saved_pending` with sidecar error details when
  the file was saved but could not be applied. Profile add/remove, settings,
  schedule, selection, and profile-use routes keep this same file synchronized
  through the daemon transaction;
- `GET /v1/app/ip` answers the proxy exit report. `?fresh=1` bypasses a
  still-valid cache entry (the startup check uses it); without the flag the
  existing cache semantics apply and `cached` says which happened. The report
  keeps every source separate — `sources[]` carries `sourceId`, the `target`
  host that was queried, `checkedAt`, the address and, only when that same body
  ties a place to that same address, a `region` tagged with `sourceId` and
  `approximate: true`. Report level `region`/`regionStatus` are
  `reported` (one agreed address with a place), `not_reported` (address known,
  no usable place), `disagreeing` (sources returned different addresses) or
  `source_failed` (no usable address at all). A region is never taken from a
  node name, another source or another address; see
  `test/exit-ip-region.test.mjs`. Every answer goes through the instance's mixed
  port, so a direct control result can never be passed off as the proxy exit;
- `/v1/app/profiles/<id>/settings`, `/schedule`, `/overrides` for profile
  configuration;
- `/v1/app/proxies`, `/connections`, `/logs`, `/runtime`, `/doctor`, `/ip`,
  `/service/*`, `/core/*`, `/setup/*`, `/migrate/*` for explicit operations.
  The logs surface returns a bounded daemon-owned snapshot
  (`{lines, streamError}`) — a broken controller stream is reported instead of
  being passed off as live lines; the TUI never receives the controller secret
  or opens the controller WebSocket itself.
- `POST /v1/app/proxies/test` takes `{group, noWait?, timeoutMs?}` and answers a
  latency report whose target keys are `<group>/<node>`. It probes through the
  controller's group endpoint (`/group/<name>/delay`) because provider-backed
  members are not addressable as `/proxies/<node>` and a per-node probe answers
  `404`. A member the controller could not measure within the timeout is
  reported as `timeout` with `delayMs: null`; built-in outbounds that can never
  answer (`REJECT`, `REJECT-DROP`, `PASS`) are listed in `skipped`.
- `POST /v1/app/proxies/select` takes `{group, node}`, refuses automatic groups
  and answers `verified: false` when the controller does not report the node
  back.
- `POST /v1/app/profiles/<id>/overrides/disable` takes `{kind}` and clears only
  that slot (`plain`/`script`/`mixin`), keeping the other bindings; a
  `{asset: null}` bind remains the whole-binding reset.

Every mutation routes through the durable operation queue and records the route
as its `kind` (`profile.refresh`, `proxy.test`, `override`-family,
`connection.close`, …) so the Activity view can tell operations apart. Domain
service failures are translated to the protocol code they mean: missing profiles,
groups, nodes and assets are `not_found`; validation failures are
`invalid_request`; an unverified selection is `outcome_unknown`; a stale one is
`revision_conflict`; a missing state file is `storage_failed`.

Authentication, body limits and the `{ok, protocol, revision, data|error}`
envelope are identical to the fixed endpoints. The server only dispatches these
routes when an application router is assembled; when it is absent the response
is `not_found` (never a disk-write fallback). Application errors use a stable
protocol code so clients can map them to exit codes without parsing messages.

The v2 CLI (`src/cli/v2.ts`) only imports the IPC client and instance path
helpers; it performs no direct state, controller or lock writes.
