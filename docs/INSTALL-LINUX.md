# Linux install and first-run setup

Language: [English](./INSTALL-LINUX.md) | [中文](./INSTALL-LINUX_ZH.md)

This release runs **Mihomo (Clash.Meta) on Linux** through a managed instance.
Setup uses independent manager and core units when systemd or OpenRC is active.
Without either manager, `clashtui service run --instance=<DIR>` supervises the
manager and core in the foreground for the environment's existing startup
entry.

The retired direct-write runtime is gone: its root `config.yaml`,
`clashtui.db`, sing-box readers, template engine, old profile/update commands,
and migration command are not part of this product. Fresh setup does not import
those files and never deletes them. An existing managed v2 instance is different:
if its user YAML is absent, startup exports the managed profiles and settings to
the new YAML while preserving its active generation.

Fresh setup does not import retired direct-write configuration files or delete
them.

## Requirements

| Needed | Value | Why |
| --- | --- | --- |
| Linux | Any distribution that meets the runtime and architecture checks | distro ID is not an installation gate |
| Architecture | `amd64` or `arm64` | official mihomo release assets |
| Service manager | systemd or OpenRC when active; otherwise an existing startup entry | no-init mode does not need sudo or a native unit |
| Node.js | **>= 22 (LTS)** | CLI, TUI and daemon are JavaScript |
| npm | present and runnable | installs the package and its dependencies |
| A user with sudo | for native unit installs only | setup prints every privileged command first |

TUN defaults to off. The system proxy and shell environment are never changed,
and no existing service or file is stopped, adopted or deleted.

If the installed `clashtui` answers `needs Node.js 22 or newer`, the interpreter
`/usr/bin/env node` resolved is not the one the installer checked — the message
prints the path it actually used, which is the thing to fix (a stock Ubuntu ships
Node 18 in `/usr/bin`).

## Where the release assets live

This project publishes its Linux package and bootstrap from its own release
repository. An install command must name the repository that carries these
assets.

| | |
| --- | --- |
| Releases live in | `She1ry/clashtui` — the new public repository for the reviewed clean-history snapshot |
| Assets per release | `clashtui-node-<tag>.tgz`, `clashtui-bootstrap-<tag>.sh`, each with its `.sha256` |
| First stable tag | `v1.0.0` |
| Published by | pushing that tag: `.github/workflows/release.yml` builds and attaches the four files |

The bootstrap downloads with plain `curl` and no credentials. The first stable
tag must wait until the reviewed source snapshot is pushed, its public contents
pass the privacy scan, and anonymous asset downloads are verified. The old
`She1ry/mihomo-tui` repository remains private and is not the release source.

## Install from a clone

This is the path your own machines use: SSH is the credential a fresh machine
already has, and the clone is the same tree a release is built from.

```bash
git clone https://github.com/She1ry/clashtui.git
cd clashtui/packages/clashtui
npm ci
npm run install:linux -- --prefix "$HOME/.local"
export PATH="$HOME/.local/bin:$PATH"
clashtui --version
```

`clashtui --version` must not carry a `-dirty` suffix — that suffix means the
tree it was built from is not the committed code. Add `--dry-run` to the
installer to print its steps without writing anything.

## Install a published release with the bootstrap

The bootstrap is a version-pinned script published beside each release. It
checks the host, verifies the package's SHA-256 against its sidecar, installs
into **your own** prefix and then starts first-run setup.

```bash
tag=v1.0.0 # use only after the public release and assets are available
gh release download "$tag" --repo She1ry/clashtui --pattern 'clashtui-*'
sha256sum -c "clashtui-bootstrap-$tag.sh.sha256"
sha256sum -c "clashtui-node-$tag.tgz.sha256"
sh "clashtui-bootstrap-$tag.sh" --from "./clashtui-node-$tag.tgz"
```

`--from` is the offline path: the script refuses a tarball with no `.sha256`
beside it, and never installs what it cannot verify. Without `--from` the script
fetches the pinned tag's asset anonymously from `She1ry/clashtui`.

`sh clashtui-bootstrap-<tag>.sh --help` lists the options:

| Option | Effect |
| --- | --- |
| `--tag <v…>` | install a different release tag (the script prints the pinned one by default) |
| `--prefix <DIR>` | user-writable install prefix (default `$HOME/.local`) |
| `--from <FILE>` | install a tarball you already have; needs its `.sha256` beside it |
| `--repo <OWNER/NAME>` | release assets of another repository |
| `--base-url <URL>` | fetch the assets from somewhere else |
| `--dry-run` | print every step, fetch and write nothing |
| `--no-setup` | install only |
| `--yes` | skip the confirmation prompt |

Check first without touching anything:

```bash
sh clashtui-bootstrap-v1.0.0.sh --dry-run
```

If a check fails, the bootstrap stops and says so; it never installs an
unverified package and never elevates:

```
clashtui-bootstrap: this host is not ready: node npm
clashtui-bootstrap: nothing was downloaded, installed or changed.
```

`$HOME/.local/bin` is added to PATH only by you — the script prints the line:

```
The user-level bin directory is not on PATH. Add it to your shell profile:
  export PATH="$HOME/.local/bin:$PATH"
```

## First-run setup

Run `clashtui` with no instance configured and the wizard starts. It reads the
host, asks the few questions the install needs, and prints a reviewable plan
**before** anything happens:

```
Instance directory [$HOME/.local/share/clashtui/default]:
Run services as user [you]:
Manager service name [clashtui-manager]:
Mihomo service name [mihomo-core]:
Loopback controller port [19090]:
Mixed proxy port [7890]:
```

The plan lists the instance, run user, core version, service mode, endpoints,
every step with its status, and every command that needs administrator
permission. On systemd/OpenRC hosts, setup registers two independent units. If
neither is active, it prints the exact foreground command and does not change
the environment's startup entry. Only after `Proceed with these changes? [y/N]`
does setup create the instance and install the verified core:

1. create a schema-v3 instance (directory `0700`, files private; existing
   schema-v2 native instances remain readable);
2. install the mihomo core with digest verification and a candidate-config
   pre-check;
3. on systemd/OpenRC, register the independent manager and core units. On a
   no-init host, use the printed `service run` command below.

Native units are independent: neither references the other, and registering one
never touches the other. On no-init hosts, setup leaves startup integration to
the operator. Declining, or a refusal at the `sudo` prompt, stops the sequence
and keeps completed user-level work — rerunning `clashtui` resumes from the
verified steps instead of starting over.

### Container or shell-PID1 startup

After no-init setup, add the printed command to the environment's existing
startup entry. For example, a container entry can use:

```sh
exec clashtui --instance="$HOME/.local/share/clashtui/default" service run
```

The command owns that instance's manager and Mihomo processes, stays in the
foreground, and keeps them running when TUI or CLI clients exit. Send `SIGTERM`
to the entry to stop both. When the environment restarts, it starts them again
by calling the entry. The launcher refuses a second owner for the same
instance, writes a private owner record under `<instance>/run/`, and does not
edit an outer startup file, install a nested container, or change host port
mapping. Use a separate instance path for each environment.

No subscription is configured by setup: the interface starts with an empty
profile list, and adding one is your next step on the Profiles page.

## Ports and TUN

Setup checks the controller and mixed proxy ports in the current Linux
environment when it plans, then checks them again immediately before the first
write. An occupied or unreadable port blocks setup. Choose another port or
exit; setup never stops the listener that owns it. These checks run in the
container's own network namespace and do not inspect or change host port
publishing.

The private `clashtui.yaml` starts with `network.tun.enabled: false`. A profile's
`settings.tun.enable` overrides that shared default. When the effective active
profile setting enables TUN, the daemon checks that `/dev/net/tun` is an
accessible character device and that its process has `CAP_NET_ADMIN` in the
current environment. It does not create a TUN interface or change routes,
firewall rules, system proxy settings, or container settings. If a check fails,
the YAML reconciliation status reports why and the last working runtime stays
active. When checks pass, the candidate is validated before it is saved; an
active TUN change is marked as needing a core restart and is not restarted
silently.

For a container, supply the device and capability through the container
runtime when TUN is wanted, for example Docker's `--device=/dev/net/tun` and
`--cap-add=NET_ADMIN`. clashtui never edits the container definition or asks
for a published host port.

Setup is interactive only: with no terminal on stdin the wizard says so and exits
without creating anything. Fresh instances are created by the wizard. Existing
managed v2 data is exported to the user YAML only when that YAML is absent; the
retired direct-write files remain untouched.

## After setup

```bash
clashtui                 # the managed TUI for the default instance
clashtui status          # daemon, core, scheduler, active profile
clashtui doctor          # read-only diagnostics (--network is the only public check)
```

`clashtui` selects, in order: `--instance=<DIR>`, then `CLASHTUI_INSTANCE`, then
`${XDG_DATA_HOME:-$HOME/.local/share}/clashtui/default`. A directory that is not
a managed instance is refused rather than initialised:

```
Error: /home/example/scratch is not a managed instance; run setup first.
```

If the instance exists but its manager is not running, the message says so and
names the fix — it is not a crash and it does not start anything by itself:

```
Error: the manager for /home/example/.local/share/clashtui/default is not running (no control token under /run/user/1000/clashtui/inst_…).
Start it with: clashtui --instance=/home/example/.local/share/clashtui/default daemon start
```

For an external/no-init instance, the suggested command is
`clashtui --instance=<DIR> service run`; it stays in the foreground for the
environment's startup entry.

Several instances are supported: set up each in its own directory and select it
with `--instance=<DIR>` or `CLASHTUI_INSTANCE`.

## Backup boundaries

The managed runtime lives under its instance directory:

```
<instance>/instance.json          identity, services, endpoints
<instance>/state/current.json     schema v2 state
<instance>/profiles/              subscription files and caches
<instance>/generations/           published core configurations
<instance>/runtime/               the config the core actually reads
<instance>/bin/                   installed core versions + current symlink
<instance>/{operations,transactions,locks,logs,run}/
```

The desired user configuration is stored separately at
`${XDG_CONFIG_HOME}/clashtui/clashtui.yaml` when `XDG_CONFIG_HOME` is absolute,
otherwise `$HOME/.config/clashtui/clashtui.yaml`, beside any
`<profile-id>.js` scripts. Back up both locations. For systemd/OpenRC, stop the
core from the TUI System page (`X`, confirm), exit the TUI, then stop the
manager. For an external instance, send `SIGTERM` to the configured `service
run` process; that stops both supervised processes. Restore both archives to
their original paths before starting again.

Before a native backup, stop the Mihomo core from the TUI System page (`X`,
confirm), exit the TUI, then stop the manager unit:

```bash
instance="$HOME/.local/share/clashtui/default"
case "${XDG_CONFIG_HOME:-}" in /*) config_base="$XDG_CONFIG_HOME" ;; *) config_base="$HOME/.config" ;; esac
config_root="$config_base/clashtui"
clashtui --instance="$instance" daemon stop  # native manager unit only
tar -C "$(dirname "$instance")" -czf "clashtui-instance-$(date +%Y%m%d-%H%M%S).tgz" "$(basename "$instance")"
tar -C "$(dirname "$config_root")" -czf "clashtui-user-config-$(date +%Y%m%d-%H%M%S).tgz" "$(basename "$config_root")"
```

The core's previous version and transaction records are inside the instance.
The config archive contains subscription URLs and trusted scripts, so keep both
archives private. A restore must include both the instance and user config; the
old direct-write `config.yaml` format is not used.

## Upgrade and rollback

**Package.** Install the new verified tarball into the same prefix. Instance
data and the user-owned YAML/script directory live outside the package and are
not replaced by npm installation:

```bash
sha256sum -c clashtui-node-<new-tag>.tgz.sha256
npm install --global --prefix "$HOME/.local" ./clashtui-node-<new-tag>.tgz
clashtui --version
```

Rollback is a reinstall of the previous tarball. There is no automatic state
downgrade: if a newer release wrote a higher `schemaVersion`, restore the
instance and user-config backups instead.

**Core.** The core is versioned inside the instance and rolls back on its own:

```bash
clashtui core status
clashtui core update           # within the saved channel
clashtui core rollback         # back to the recorded previous core
```

A failed core install keeps the running binary — the update reports the failure
and the old version stays in place.

## Removing services

For systemd/OpenRC instances, `service remove` unregisters the core unit and
keeps every file. Stop the core from the TUI System page first. External
instances have no native unit: remove the
`clashtui service run --instance=<DIR>` line from the environment's startup
entry yourself, then send `SIGTERM` to any running launcher.

```bash
clashtui --instance=<DIR> service remove  # native backend only; keeps instance data
clashtui --instance=<DIR> daemon stop     # native manager unit only
```

For a systemd manager unit, removing it is an explicit administrator-level
action. On OpenRC, use the corresponding `rc-service` and `rc-update` commands.
For example, systemd uses:

```bash
sudo systemctl disable --now clashtui-manager.service
sudo rm /etc/systemd/system/clashtui-manager.service
sudo systemctl daemon-reload
```

Neither path deletes an instance directory, a core binary, an old
`config.yaml` or a `clashtui.db`. Uninstalling the npm package leaves services,
instances and old files exactly where they were.

## If setup cannot continue

Every refusal is stated with the reason and the choice:

| Message | What it means |
| --- | --- |
| `this host is outside the automated setup target` | Linux, `amd64`/`arm64`, Node.js 22+, or npm is missing; the distro name is not a gate |
| `controller port …` or `mixed port …` | the port is occupied or could not be checked in this environment: choose another port or exit; no process is signalled |
| `<unit> ownership is ambiguous` | a unit of that name is running and is not recognisably ours; it is not adopted, stopped or overwritten |
| `already records …` | the instance directory disagrees with your answers; keep the recorded values or pick another directory |
| `holds retired-runtime files` | old data is in that directory; choose another one — the files stay untouched |
| `No core release could be resolved` | the release could not be verified; nothing was downloaded or created |

If applying a YAML edit reports that TUN is unavailable, keep TUN disabled or
provide `/dev/net/tun` and `CAP_NET_ADMIN` to the current container/runtime, then
save the file again. The last known-good core configuration remains in place
until a candidate passes its checks and any required restart is confirmed.
