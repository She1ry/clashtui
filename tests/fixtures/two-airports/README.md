# Two-airport fixture (v2 data model)

Fixed, fully offline sample for the `add-mihomo-management-daemon` change. It
is the reference input for the versioned state, generation and publish tests
(tasks 1.1–2.6, 4.x). Nothing here depends on the user's real config
directory, the live controller, the network or a service manager.

## Contents

| Path | Purpose |
| --- | --- |
| `clashtui.db` | Legacy YAML database with every historical tag form (`File`, `!Url`, `!Generated`, `!Template` + `proxy_provider_groups`, `Singbox`). |
| `manifest.json` | Machine-readable description of the fixture: profile IDs, stage files, expected results and invariants. |
| `sources/alpha.yaml`, `sources/beta.yaml` | Two complete Mihomo subscription bodies. Both declare a provider named **`airport`** at the *same* generation-relative path but with **different URLs, intervals and node sets**. |
| `overrides/*-plain.yaml` | Per-profile plain (normal) override, applied before the script. |
| `scripts/*-override.mjs` | Per-profile script override, protocol v1 (`{schemaVersion:1, profile:{name}, config}`). |
| `mixins/*-mixin.yaml` | Per-profile mixin, applied after the script. |
| `settings/*.json` | Sparse personal settings for the profile (`{}` means "follow the profile"). |
| `expected/*.effective.yaml` | Expected effective configuration **after** every stage, with generation-relative provider paths. |

## Fixed transformation order

This is the order specified by `design.md` §5. A generation implementation
must reproduce it exactly:

1. read the full source;
2. apply the per-profile plain override (deep merge; scalars and arrays
   replace, mappings merge);
3. execute the per-profile script v1 once;
4. apply the per-profile mixin (`prepend-rules`, `append-rules`, `set`,
   `fill-if-absent`, `inject-node`);
5. apply the sparse personal settings (deep merge, same rules as step 2);
6. force the instance-level control endpoint and controller secret;
7. run `mihomo -t` on the candidate.

Steps 2–5 are **not** allowed to overwrite `external-controller` or `secret`:
step 6 is last. Provider `path` values stay generation-relative; the publish
step prefixes them with the generation directory (no absolute paths appear in
the expected files).

## Documented expectations

`alpha`:

- `mixed-port: 7891` and `ipv6: false` come from `settings/alpha.json`
  (they override the source's `7890`).
- `log-level: warning` comes from the script.
- Rules are, in order: the mixin prepend, the source rule, the script append
  (the script runs before the mixin and appends to the then-current list, then
  the mixin prepends).
- `dns.enable`/`profile.store-selected` come from the plain override.

`beta`:

- `settings/beta.json` is `{}`: `mixed-port` follows the source (`7890`).
- `log-level: debug` comes from the script.
- Rules are, in order: the source rule, the script append, the mixin append.
- `keep-alive-interval: 30` is filled by the mixin only because it is absent.

Both: the provider is named `airport` and lives at `./providers/airport.yaml`,
but `alpha` resolves to `https://alpha.example.invalid/...` (interval 3600)
while `beta` resolves to `https://beta.example.invalid/...` (interval 7200).
A shared cache keyed only by provider name or path would leak one airport's
nodes into the other; the fixture makes that failure observable.

All hosts and tokens are `example.invalid` / `REDACTED`. Every URL and node is
in the RFC 5737 documentation ranges; no fixture makes a network request.

## Independent verification

`packages/clashtui/test/fixtures-two-airports.test.mjs` verifies the fixture
without importing any generation code:

- every manifest path resolves inside this directory (no absolute path, no
  `..`, no `~`, no user directory);
- the legacy database parses through the existing `parseDatabase` adapter and
  keeps all tag forms;
- the two sources really collide on provider name/path and differ on URL,
  interval and nodes;
- each expected file contains exactly the values produced by the declared
  stages (settings, script, mixin, plain override, forced endpoint);
- the scripts, executed with a protocol-v1 request, return exactly the
  documented config delta;
- expected files contain no absolute path and no `..` provider path.
