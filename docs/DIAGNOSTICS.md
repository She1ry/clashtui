# Latency, node selection, exit IP and diagnostics

This page defines what each result means. None of these operations writes a
profile, runs a script or starts/stops a service; node testing in particular
never changes the selected node.

## Latency (`proxy test` / `mihomo-cli speed` semantics)

- A delay is **milliseconds of round-trip latency**, not throughput. A separate
  bandwidth test reports a rate (MB/s) and must not be mixed into a latency
  column.
- A timeout or failed dial is `timeout`/`error` with **no delay value**. It is
  never shown as `0 ms`; zero would sort as the fastest node.
- Results are keyed by `provider/node` (inline nodes use `inline/node`). Two
  provider caches can expose the same node name; their results stay separate.
- Tests run with bounded concurrency and an overall deadline and can be
  cancelled. Cancelled/partial reports are marked incomplete.
- A test only reports; it never selects a node, changes a group or writes state.

## Explicit node selection (`proxy select`)

- Only a manual group (`Selector`) can be changed. `URLTest`, `Fallback` and
  `LoadBalance` are automatic and are rejected as not selectable, even if they
  expose an `all` list and a `now` field.
- The node must be a member of that group. The controller is asked to select it
  and is then read back; a selection the controller does not confirm is an
  error, not a success.
- The profile revision and active generation are captured before the request.
  If either changed while it ran, the late selection is rejected and not saved,
  so switching profiles never inherits a stale choice from the previous one.
- An inactive profile has no running groups to verify: only its saved selection
  is recorded and applied when it is switched to.

## Exit IP (`ip` / `status` exit check)

- The check uses the **explicit proxy** transport, never proxy environment
  variables. A direct request is only possible as an explicit opt-in and is
  labelled `direct`; it is a control, not proof of the proxy exit.
- Two independent sources are queried. If both succeed and agree, the address is
  reported with `consistent: true`. If they disagree, no address is reported
  (`consistent: false`). Fewer than two successes leave consistency unknown.
- HTTP errors, proxy failures, timeouts and bodies without a valid address keep
  `ip: null`; an API that is reachable through the proxy does not prove the exit
  works.
- Results are cached per proxy target and source set with a TTL (default five
  minutes). A cached answer includes `cached: true` and its age; invalidation or
  a target change forces a fresh check.
- Under TUN, a direct comparison is labelled "not using an explicit proxy"; it
  must not be presented as the proxy's exit address.

## Read-only `doctor`

`doctor` reads and reports; it never initializes or modifies files, runs
scripts, starts services or contacts public endpoints.

Default checks:

| Check | Evidence |
| --- | --- |
| instance | `instance.json` parses and its schema/backend |
| state | authoritative state revision and profile count |
| profile | source kind/revision, saved generation reference |
| generation | manifest completeness and rule count |
| apply | last apply state (`recovery_required`/`unconfirmed` are warnings/failures) |
| schedule | enabled/disabled, next due time, last success, failure count |
| recovery | unresolved publish journals (business writes blocked) |
| controller | loopback API reachable and current mode |

`--network` (or an explicit "check exit" action) is the only path that goes to
the public internet; without it the network check is `skipped`.

Status levels are evidence, not a single green light: `ok`, `warn` (usable but
needs attention), `fail` (blocking or unusable evidence) and `skipped` (not
checked). Sensitive values (tokens, subscription URLs, controller secret, full
configuration) are never included in the normal output; profile/list evidence
uses IDs, counts and timestamps.

The controller check only proves the loopback API answers. It does not prove
that the core service is the expected binary, that the candidate matches the
running config, or that traffic actually exits through a node.

## Port and TUN setup errors

Setup probes ports in the current Linux network namespace and repeats the
controller/mixed-port check immediately before its first write. `occupied`
means a listener already owns that port; `unknown` means the probe could not
establish that it is free. Both block setup. Pick another port or exit. No
listener is killed, and no host port publishing or routing is changed.

Enabling TUN checks `/dev/net/tun` and the current process's effective
`CAP_NET_ADMIN`. If either is missing or cannot be verified, the YAML
reconciliation reports an apply error and keeps the previous runtime. In a
container, pass the device and capability through the container runtime; the
application does not change the container or host network configuration. TUN
is disabled in a fresh YAML file, and a validated active TUN change remains
pending until the core restart is confirmed.
