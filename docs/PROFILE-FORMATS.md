# Profile sources and generated Mihomo configuration

Language: [English](./PROFILE-FORMATS.md) | [中文](./PROFILE-FORMATS_ZH.md)

The maintained product accepts **Mihomo YAML** profiles on Linux. A profile is
identified by a stable ID; its display name can change without changing its
source or saved selections. Profiles and desired settings live in the private
user YAML. Runtime state and generated configurations live under the managed
instance. The retired sing-box and template formats are not read.

## Profile sources

Each profile uses one of two sources:

| Source | Behavior |
| --- | --- |
| `url` | Fetches a remote subscription over HTTP(S) on a manual or scheduled refresh |
| `file` | Reads a local Mihomo YAML file; it has no scheduled refresh |

A source document is YAML for Mihomo. It may contain Mihomo-supported sections
such as `proxies`, `proxy-groups`, `rules`, `proxy-providers`, `rule-providers`,
and `tun`. The installed Mihomo core remains the authority for final config
validation.

The profile source, schedule, personal settings, and explicit group selections
are represented in the private YAML. A minimal sanitized shape is:

```yaml
schemaVersion: 1
activeProfileId: prof_0123456789abcdef01234567
network:
  ports: { mixed: 7890, http: null, socks: null, redir: null, tproxy: null }
  tun: { enabled: false }
profiles:
  - profileId: prof_0123456789abcdef01234567
    name: Example
    source: { kind: url, url: https://subscription.invalid/example }
    schedule: { enabled: false, intervalSeconds: null }
    settings: {}
    selections: {}
ui: { language: en }
```

Only documented fields are accepted. Profile settings are limited to supported
ports, `allow-lan`, `mode`, `log-level`, and `tun.enable`; shared instance
ports and TUN defaults are described in
[STORAGE-LAYOUT.md](./STORAGE-LAYOUT.md#user-yaml-schema-v1). Unknown keys and
unsupported schema versions are errors.

Examples must use synthetic values and reserved `.invalid` domains. Do not put
real subscription URLs, tokens, or user configuration in the repository.

## Refresh schedules

URL profiles may refresh manually or on a schedule. Intervals range from 300 to
604800 seconds. A valid external schedule edit changes future due times but
does not immediately fetch the subscription. File profiles cannot be scheduled.
Transport and failures are reported by the refresh operation; a failed fetch,
script, or candidate check leaves the last known-good generation available.

The daemon stores retry, last-success, and next-due runtime details in the
instance. Those runtime fields are not written to the user YAML. See
[OPERATIONS.md](./OPERATIONS.md#profiles-and-refresh) for daily use.

## Candidate generation

When a profile is applied or refreshed, ClashTui reads its saved source and
builds a candidate generation. Profile settings, saved selections, configured
overrides, and the applicable script/mixin bindings are applied using the
documented precedence. The candidate is checked by the managed Mihomo core
before publication. If generation, validation, or publication fails, the
previous active generation remains in place. Runtime status and operation
records report whether the result was applied, saved pending restart, or failed;
see [DEPLOY-RECOVERY.md](./DEPLOY-RECOVERY.md).

TUN starts disabled. A profile's `tun.enable` may override the shared setting.
The current environment must provide `/dev/net/tun` and `CAP_NET_ADMIN`; a
restart-required change can be saved as pending restart after the candidate
passes validation.

## Overrides and scripts

The conventional `<profile-id>.js` file beside `clashtui.yaml` enables a local
script for that stable profile ID. The daemon watches the active profile's
script and validates candidates after edits or removal. It runs as trusted
local code with the daemon user's permissions and has no sandbox. Removing the
file falls back to that profile's managed script binding, if present.

The advanced override system separately manages plain overrides, script
assets, and mixins per profile. Imported script revisions remain pinned unless
the user explicitly enables source following. See
[EXTENSION-HOOKS.md](./EXTENSION-HOOKS.md) for precedence, the script protocol,
and execution limits.

## References

- [STORAGE-LAYOUT.md](./STORAGE-LAYOUT.md) — user YAML schema and private paths
- [CLI-USAGE.md](./CLI-USAGE.md#profiles) — profile source commands
- [OPERATIONS.md](./OPERATIONS.md) — service and refresh behavior
- [DEPLOY-RECOVERY.md](./DEPLOY-RECOVERY.md) — candidate and apply outcomes
