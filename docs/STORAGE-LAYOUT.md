# Storage, configuration, and backups

Language: [English](./STORAGE-LAYOUT.md) | [中文](./STORAGE-LAYOUT_ZH.md)

ClashTui stores desired settings in a private user YAML file and stores applied
runtime state in a separate managed instance. The retired direct-write
`~/.config/clashtui/config.yaml` and `clashtui.db` are not inputs to this
managed runtime.

## Paths

The default instance is `${XDG_DATA_HOME:-$HOME/.local/share}/clashtui/default`.
An absolute `XDG_DATA_HOME` is used; otherwise ClashTui uses `$HOME/.local/share`.
Select another existing managed instance with `--instance=<DIR>` or
`CLASHTUI_INSTANCE`.

The private user configuration is `${XDG_CONFIG_HOME}/clashtui/clashtui.yaml`
when `XDG_CONFIG_HOME` is absolute; otherwise it is
`${HOME}/.config/clashtui/clashtui.yaml`. Files named `<profile-id>.js` beside
this YAML are conventional scripts for the matching stable profile ID.

## Managed instance

```text
<instance>/
  instance.json                       # instance ID, backend, paths and endpoints
  state/current.json                  # strict committed profile/runtime projection
  user-config-reconciliation.json      # private YAML digest and apply error
  profiles/<id>/sources/<rev>/         # source bytes and private URL descriptor
  generations/<id>/                    # immutable candidate config and manifest
  runtime/current -> ../generations/... # generation selected for the core
  bin/versions/<version>/              # verified Mihomo binaries
  operations/ transactions/ locks/ logs/ run/
```

The instance directory and private runtime directories are owned by the
instance user. Private directories use `0700`; state, tokens, source
descriptors, scripts, and user configuration use owner-only permissions. The
instance state file is a runtime record, not a second editable settings file.
See [V2-DATA-MODEL.md](./V2-DATA-MODEL.md) for the strict state and generation
schemas.

## User YAML schema v1

The top-level document accepts only `schemaVersion`, `activeProfileId`,
`network`, `profiles`, and `ui`. Unknown keys and unsupported schema versions
are errors; arbitrary Mihomo fields are not a general-purpose edit surface.

```yaml
schemaVersion: 1
activeProfileId: prof_0123456789abcdef01234567
network:
  ports:
    mixed: 7890
    http: null
    socks: null
    redir: null
    tproxy: null
  tun:
    enabled: false
profiles:
  - profileId: prof_0123456789abcdef01234567
    name: Home
    source:
      kind: url
      url: https://subscription.invalid/sub?token=EXAMPLE
    schedule:
      enabled: false
      intervalSeconds: null
    settings: {}
    selections: {}
ui:
  language: en
```

Supported profile fields:

| Field | Accepted values |
| --- | --- |
| `profileId` | Stable `prof_<24 hex>` ID; never derived from a display name or URL |
| `name` | Non-empty display name |
| `source` | `{kind: url, url: http(s)://…}` or `{kind: file, path: …}` |
| `schedule` | `enabled` plus `intervalSeconds`; enabled values are 300–604800 seconds; file profiles cannot refresh |
| `settings` | `mixed-port`, `port`, `socks-port`, `redir-port`, `tproxy-port`, `allow-lan`, `mode`, `log-level`, and `tun.enable` |
| `selections` | Proxy-group name to selected node name |

Ports in `network.ports` are nullable integers from 0 through 65535. A non-null
shared port supplies the profile setting only when that profile does not set
the corresponding value. Profile settings take precedence. The shared TUN
setting defaults to `false`; `profiles[].settings.tun.enable` overrides it for
that profile.

The daemon creates the configuration directory as `0700` and the YAML as
`0600`. TUI and CLI writes use a digest-checked atomic replacement. The daemon
watches the parent directory and periodically rechecks the digest so atomic
file replacement and filesystems with unreliable watch events are covered.
Invalid YAML, unknown fields, failed candidate validation, or failed network
preflight keep the previous working generation in place and report the error.

Subscription URLs can contain credentials. Do not commit, publish, or attach a
real `clashtui.yaml` to an issue. Examples use the reserved `.invalid` domain
and synthetic tokens.

## Conventional scripts

Place `<profile-id>.js` beside `clashtui.yaml`. Its presence enables the script
for that stable profile ID; renaming the profile does not change the binding.
The file must be a private, owner-owned regular file. It is trusted local code,
not a sandboxed plugin, and runs with the current user's permissions. Editing
the active script builds and validates a candidate before apply; a failure
leaves the last known-good runtime in place. See
[EXTENSION-HOOKS.md](./EXTENSION-HOOKS.md) for script and mixin details.

## Upgrade migration

When an existing managed v2 instance starts and the user YAML does not exist,
ClashTui exports stable IDs, profile sources, names, schedules, personal
settings, selections, and enabled scripts. The export is idempotent and records
its digest in the sidecar. If the YAML already exists, ClashTui validates and
reconciles it instead of replacing it. The retired direct-write `config.yaml`
and database are not read, overwritten, or deleted.

## Back up and restore

Back up both the instance and the user configuration directory. The latter
contains subscription URLs and scripts, so protect both archives as secrets.
For systemd/OpenRC, stop the core from the TUI System page (`X`, confirm), exit
the TUI, then stop the manager. For an external instance, read its launcher PID
from `service status --json` and send that process `SIGTERM`.

```bash
instance="$HOME/.local/share/clashtui/default"
case "${XDG_CONFIG_HOME:-}" in /*) config_base="$XDG_CONFIG_HOME" ;; *) config_base="$HOME/.config" ;; esac
config_root="$config_base/clashtui"
clashtui --instance="$instance" daemon stop
tar -C "$(dirname "$instance")" -czf clashtui-instance-backup.tgz "$(basename "$instance")"
tar -C "$(dirname "$config_root")" -czf clashtui-user-config-backup.tgz "$(basename "$config_root")"
```

The service commands above are for native systemd/OpenRC instances. Restore
both archives to their original paths before starting the instance. Package
rollback reinstalls a package; it does not downgrade instance or YAML schema.
Keep a backup from the matching state version for a schema rollback.

## Network and TUN

Port probes and TUN checks run in the current environment. Setup repeats its
controller/mixed-port check immediately before its first write. An occupied or
unknown port blocks the operation; no process is stopped. TUN requires an
accessible `/dev/net/tun` character device and `CAP_NET_ADMIN` in the current
environment. ClashTui does not change host routes, firewall rules, host port
publishing, or the system proxy. See [DIAGNOSTICS.md](./DIAGNOSTICS.md) for
failure guidance.
