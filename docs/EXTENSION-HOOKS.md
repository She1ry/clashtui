# Extension hook and mixin

Port of the optional `extensions/` stages:
`packages/clashtui/src/extensions/`.

Both stages are **OFF by default**. With no `extensions.toml`, or with every
`enabled = false`, the candidate is upstream-equivalent and Node.js is never
required.

## Settings (`extensions/extensions.toml`)

```toml
[script_override]
enabled = false
runtime = "node"                 # "node" or an absolute path
script = "~/.config/clashtui/extensions/override.mjs"
timeout_ms = 5000                # 1..120000
max_output_bytes = 4194304       # 1..67108864; caps input and stdout

[mixin]
enabled = false
file = "extensions/mixin.yaml"

[snapshot]
enabled = true
include_profile = true
```

- Missing file → defaults. Empty file → defaults.
- Unknown keys at any level are rejected (`unknown field ...`).
- `runtime` may be a relative string only while the hook is disabled.
- `~`, `~/` and relative paths resolve against `HOME` / the config root; no
  shell is involved.
- Script existence is checked only when enabled.

## Stage order (immutable)

```
profile + core override + clashtui cleanup
  -> [enabled] script_override (full config in, full config out)
  -> [enabled] mixin (last word)
  -> [later] mihomo -t validation -> deploy
```

`applyStages` returns a new mapping; failures are wrapped with the Rust
contexts:

- `script override failed; the running config was NOT changed`
- `mixin failed; the running config was NOT changed`

The cause is preserved on the error chain. No live file, DB, service, snapshot
or backup is touched by either stage.

## Script protocol v1

**stdin** (one UTF-8 JSON object):

```json
{
  "schemaVersion": 1,
  "profile": { "name": "example-profile" },
  "paths": {
    "instanceRoot": "/home/example/.local/share/clashtui/default",
    "configRoot": "/home/example/.local/share/clashtui/default",
    "runtimeDir": "/home/example/.local/share/clashtui/default/runtime",
    "activeConfig": "/home/example/.local/share/clashtui/default/runtime/current",
    "activeGenerationDir": "/home/example/.local/share/clashtui/default/generations/gen_0123…",
    "providerCache": {
      "airlines": "/home/example/.local/share/clashtui/default/runtime/resources/proxy-provider/0.yaml"
    }
  },
  "config": { "mixed-port": 7890, "proxy-groups": [], "rules": [] }
}
```

`paths` is additive information, not part of the reply contract: a hook must
treat every field as optional. It exists because the candidate alone cannot
describe where it will live.

- `runtimeDir` is the core's home (`mihomo -d`). A provider path such as
  `./resources/proxy-provider/0.yaml` resolves **there**, not next to the config
  file, so this is the base a hook uses to read the node cache a filter will
  match.
- `activeGenerationDir` is the directory of the *currently applied* generation;
  `activeConfig` is the `runtime/current` pointer and is `null` when nothing is
  applied yet. The candidate's own generation does not exist while the hook
  runs, so a hook that needs fresh data must accept that it reads the applied
  one.
- `providerCache` maps each applied provider name to the cache file the core is
  using. This is the only addressable path for a filter check: the candidate's
  provider `path` still holds the source value (`./resources/proxy-providers/…`)
  and is rewritten to a numbered local file only after the stages run. It is
  `null` when no applied config exists or no provider file resolves.

**stdout** (exactly one UTF-8 JSON object, nothing else):

```json
{ "schemaVersion": 1, "config": { "mixed-port": 7890 } }
```

Rules:

- `schemaVersion` must be the **number** `1` (string/missing/2 → error).
- `config` must be a JSON object; array/null/scalar → error.
- stdout is data only; logs go to stderr. Empty stdout, mixed text, multiple
  objects, invalid JSON and invalid UTF-8 are rejected.
- Exit code must be 0.
- `timeout_ms` kills and reaps the process tree.
- `max_output_bytes` caps both the serialized input and stdout; stderr is
  capped at 64 KiB.
- stderr summaries are limited to 800 characters and never include the input
  config (subscription tokens/secrets).
- Errors before/while running the script abort the apply; nothing is written.

Strict YAML→JSON conversion (`yamlToJsonStrict`) rejects non-string mapping
keys, custom YAML tags (`!Tag`) and non-finite numbers, matching the documented
protocol limitation. The internal candidate is a JSON-compatible mapping, so
these cases normally arise only from raw YAML input.

## Mixin (`extensions/mixin.yaml`)

Exactly five top-level keys; unknown keys are a hard error:

| Key | Type | Behavior |
| --- | --- | --- |
| `prepend-rules` | list | prepend to `rules` (create if absent) |
| `append-rules` | list | append to `rules` |
| `set` | map | set/replace top-level keys |
| `fill-if-absent` | map | set only when the top-level key is absent |
| `inject-node` | map: group → list | prepend nodes to that group, deduplicating against existing entries and among the injected list |

Order: rules → `set` → `fill-if-absent` → `inject-node`. A missing file is a
no-op; a malformed file or wrong type aborts. `inject-node` fails when the
named group is absent. Existing `rules` / `proxy-groups` must be lists.

The shipped `examples/mixin.yaml` is a commented template: enabling the mixin
with it unchanged is rejected as a non-mapping, matching the Rust loader. Copy
the operations you need.

## Security

The hook is **local trusted code** with the daemon user's privileges; there is
no sandbox. It can read subscription URLs/tokens from the config. Only enable
scripts you wrote or trust. The runtime is spawned shell-free with the script
path as a separate argv element. The script receives no service-control API or
service-registration privilege from clashtui; it runs as the same Unix user as
the daemon.

## Per-profile scripts beside the user YAML

Place a script named `<profile-id>.js` beside `clashtui.yaml`. The profile ID
is shown in the Profiles view and remains stable when the display name changes.
The file must be a private, owner-owned regular file. Its presence enables it
for that profile and takes precedence over the profile's managed script asset;
the managed plain and mixin slots remain independent. With no sibling file,
the existing managed bindings remain available.

The daemon watches the active profile's script. After an edit or removal it
builds a candidate from the saved subscription source and current profile
settings, runs the script when present, and passes the candidate through the
core configuration pre-check and publication transaction. A valid reloadable
candidate is applied automatically. A change that needs a core restart is
saved as pending restart, with the running generation left in place. Script,
pre-check, and apply failures keep the last working generation and the TUI
reports the failure stage. Removing the sibling file returns to that profile's
managed script binding, if one exists; it never deletes the managed asset.

Edits to an inactive profile are picked up when it becomes active. The daemon
does not call a script through the service manager or grant it a separate
privilege. As trusted local code, it can still perform any action available to
the daemon's Unix user.

## Tests

- `test/extensions-settings.test.mjs` — defaults, unknown keys, ranges, path
  resolution, shipped example.
- `test/extensions-script.test.mjs` — protocol, example hook, timeout, caps,
  stderr summary, strict conversion.
- `test/extensions-mixin.test.mjs` — all five operations and failures.
- `test/extensions-stages.test.mjs` — order, enabled/disabled, no-write
  contexts, sidecar loading.

## v2 override examples

These examples are exercised by `packages/clashtui/test/doc-examples.test.mjs`
against the isolated two-airport fixture; copy them as-is or edit the values.
They use the unchanged protocol v1 and the stage order above.

Plain override (`assets/<sha256>.yaml`), merged after the source:

<!-- doc-example:plain -->
```yaml
mode: global
dns:
  enable: true
```
<!-- /doc-example:plain -->

Mixin (`assets/<sha256>.yaml`), applied after the script:

<!-- doc-example:mixin -->
```yaml
prepend-rules:
  - DOMAIN-SUFFIX,example.invalid,DIRECT
set:
  log-level: warning
```
<!-- /doc-example:mixin -->

Script bundle entry (`assets/scripts/<bundle-digest>/entry.mjs`). It receives the
full candidate on stdin and writes exactly one JSON object to stdout:

<!-- doc-example:script -->
```js
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const request = JSON.parse(Buffer.concat(chunks).toString('utf8'));
process.stdout.write(
  JSON.stringify({
    schemaVersion: 1,
    config: {
      ...request.config,
      rules: [...(request.config.rules ?? []), 'DOMAIN-SUFFIX,script.invalid,DIRECT'],
    },
  }),
);
```
<!-- /doc-example:script -->

Importing the script stores it under its bundle digest. Enabling it for the
active profile regenerates and publishes a candidate; a failure keeps the old
binding and running config. Disabling keeps the asset, and restoring an earlier
bundle rebinds that digest without changing the protocol.
