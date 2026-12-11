# Tasks

## 1. Retire the old runtime

- [x] 1.1 Inventory imports, CLI routes, TUI entrypoints, data formats, and package exports; record which code is exclusively legacy and which current Mihomo/extension code must remain, verified by source-reference and package-file reports.
- [x] 1.2 Remove the legacy direct-write CLI/TUI, old config/database and sing-box readers, legacy migration commands, and their package exports; verify typecheck succeeds and supported commands route only through the managed v2 daemon.
- [x] 1.3 Remove tests, fixtures, shell compatibility entrypoints, and dependencies used only by the retired runtime; verify the retained script-override/extension flow still parses `extensions.toml` and `smol-toml` remains in the production dependency graph.
- [x] 1.4 Remove stale Rust/cutover/migration documentation from the current docs tree, rewrite `docs/README.md` as a current-product index, and verify every remaining internal docs link resolves.

- [x] 1.5 Refuse sing-box input explicitly on every managed entry path (spec:
  `mihomo-only-maintenance` "Unsupported core input"); the old rejection keyed on
  the retired `dtype.kind === 'singbox'` record, so removing the readers silently
  deleted the requirement. Verify a sing-box document offered as a profile source,
  a plain override or a mixin is refused by name, with no conversion, no old-record
  read, no empty configuration published, no state revision change and no core
  check/reload. Discovered while checking the delta specs after task 1.2.

## 2. Guided first-run setup

- [x] 2.1 Implement read-only host detection for Ubuntu/Debian, systemd, amd64/arm64, Node.js 22+, npm, existing instances, service ownership, and port conflicts; verify supported and unsupported host cases without filesystem or service mutations.
- [x] 2.2 Implement the local setup coordinator using schema-v2 setup, verified core installation, and existing service operations; verify a fake-service flow creates independent manager/core services only after plan confirmation and resumes safely after interruption.
- [x] 2.3 Route first-run `clashtui` into the wizard and post-setup `clashtui` to `${XDG_DATA_HOME:-$HOME/.local/share}/clashtui/default`; verify no legacy directory/database is created and explicit `--instance` still selects custom instances.
- [x] 2.4 Add conflict and privilege cases for declined sudo, ambiguous service ownership, occupied ports, and existing legacy files; verify no unrelated service, TUN, system proxy, old file, or instance data is changed.

## 3. Release bootstrap and user documentation

- [x] 3.1 Add a version-pinned Linux bootstrap installer that checks Node/npm and architecture, verifies the matching package tarball SHA-256, installs into the current user's prefix, launches setup, and reports PATH guidance; verify dry-run, checksum failure, and unsupported-host behavior offline.
- [x] 3.2 Extend `.github/workflows/release.yml` to attach the bootstrap installer and checksum beside the existing tarball; verify the workflow accepts `v0.3.2-alpha.3`, marks it as a prerelease, and creates all three checksummed release assets.
- [x] 3.3 Rewrite Chinese and English README, `docs/INSTALL-LINUX.md`, and `docs/RELEASE.md` for the pinned preview install, guided setup, update/rollback, service removal, backup boundaries, and no-import warning; verify documented commands match the built release assets.
- [x] 3.4 Update `docs/DEPENDENCIES.md`, `docs/DEVELOPMENT.md`, and changelog entries to describe the managed-only runtime, retained extension/TOML dependency, supported automated setup target, and breaking removal; verify no retired command or platform is presented as supported.

## 4. Preview acceptance

- [x] 4.1 Run strict OpenSpec validation, `npm run typecheck`, and `npm test`; verify the entire active contract and current tests pass.
- [x] 4.2 Run the clean-prefix installer and fake-service setup acceptance on amd64 and arm64 environments where available; verify package checksum handling, user-owned files, separate service lifecycles, and that no production service or config is touched.
- [x] 4.3 Build the pinned `v0.3.2-alpha.3` package and bootstrap assets; verify tag/package base-version agreement, inspect the tarball contents for legacy runtime files, and verify each SHA-256 sidecar.
- [x] 4.4 Review the preview install instructions from a clean Ubuntu/Debian environment and record any unsupported or unavailable checks before release publication.

## Acceptance record (2026-12-10)

- 4.2 ran on **amd64 only** (`x86_64`, Ubuntu 24.04, real systemd present). No
  arm64 host or image was available, so `arm64` remains **unverified**; the
  release assets are architecture-tagged and `normalizeArch`/`legacyArtifacts`
  cases are covered by unit tests, but no arm64 install was performed.
  Evidence: `npm run install:linux -- --prefix <temp>` succeeded (43 packages,
  both bins, retired modules absent from `dist`, retired verb refused, stable
  missing-instance message, daemon refusal without a module error), then the
  installed module graph drove a fake-service setup: pass 1 with sudo refused
  returned `instanceReady/coreReady=true, servicesRegistered=false,
  unfinished=managerUnit,coreUnit`; pass 2 resumed to `complete=true`; all
  instance files were owned by the installing user (uid 1000) with
  `instance.json` at 0600 and `state/current.json` at `schemaVersion: 2`; the
  staged units never mention each other and pin `User=`; the only privileged
  verbs were `install`, `daemon-reload`, `enable`; no `/etc/systemd/system/*`
  file was created and this host's live `clashtui-v2-manager.service` /
  `clashtui-v2-mihomo.service` units and `~/.local/share/clashtui` were
  untouched.
- 4.3 built `clashtui-0.3.2.tgz` (`npm pack`) and ran the workflow's real
  `Prepare release assets` body against it: four assets produced
  (`clashtui-node-v0.3.2-alpha.3.tgz{,.sha256}`,
  `clashtui-bootstrap-v0.3.2-alpha.3.sh{,.sha256}`) and both sidecars verified
  with `sha256sum -c`. The tarball holds 567 entries (727 before the removal)
  with `dist/cli.js`, `dist/daemon/main.js`, `package.json`, `README.md`,
  `LICENSE` and no `migration/`, `profile/`, `config/{schema,state,install,
  overrides,safety,toml,template}/`, retired `tui/*` pages or `examples/`.
  Tag/package base-version agreement (`v0.3.2-alpha.3` ↔ `0.3.2`) is asserted by
  `test/release-assets.test.mjs`, which also runs the workflow's Python tag check.
  Not yet true for a real tag: `clashtui --version` reports
  `0.3.2-<sha>-dirty` while this work is uncommitted, so `v0.3.2-alpha.3` can only
  be tagged after the change is committed.

## Clean-environment review (task 4.4), 2026-12-10

Performed on a genuinely clean **Ubuntu 24.04.5 LTS** container (amd64). The
daemon had no usable proxy (its drop-in points at `127.0.0.1:7890`, nothing
listens there; the live core serves `127.0.0.1:7891`), so the image was fetched
through the registry API and `docker load`-ed instead of editing host proxy
configuration or restarting `docker.service`. The container was started with
`--network=host` and the assets bind mounted **read-only**; no host path was
written. Both the container and the image were removed afterwards
(`docker ps -aq`, `docker images -q` → 0).

Observed, in order:
- `sha256sum -c` verified both published assets in the clean filesystem.
- Pristine image (no `node`, `npm`, `curl`, no `/root/.config`, no `/root/.local`):
  `sh clashtui-bootstrap-<tag>.sh --dry-run` printed the pinned tag, then
  `this host is not ready: systemd node npm`, exit 2, and wrote nothing.
- After `apt-get install nodejs npm` — i.e. the interpreter Ubuntu actually ships
  (`/usr/bin/node` = 18.19.1, npm 9.2.0): the bootstrap reported
  `this host is not ready: systemd node`, exit 2.
- With the package installed under that stock Node 18, both `clashtui` and
  `clashtui-daemon` printed `needs Node.js 22 or newer … The interpreter it
  resolved: /usr/bin/node` and exited 2 (no dependency stack trace).
- Under Node 24: `clashtui 0.3.2-<sha>-dirty`; `--help` offered no retired verb;
  `profile select`, `service restart`, `update mihomo`, `migrate plan` and
  `--config-dir` were each refused with their replacement text; bare
  `clashtui < /dev/null` reported the terminal requirement and created no data
  directory; `clashtui-daemon --instance=/root/nope` named that directory rather
  than the retired config root.
- A real PTY first run reported `host Ubuntu 24.04.5 LTS (amd64)`,
  `systemd not detected`, `Node.js 24.19.0 / npm 9.2.0` and
  `missing: systemd` — the only true gap in a container.

Four defects this review found, each fixed with a load-bearing test:
1. `detectHost`'s default command runner was a stub that never ran, so the shipped
   wizard declared **every** host unsupported (`missing: npm`). Now it executes;
   `test/setup-default-probes.test.mjs` runs it seam-free in a child process.
2. `SetupCoordinator`'s default ownership probe was the same stub, so a foreign
   active unit looked unowned and would have been registered over. Same test file
   asserts the ambiguity blocker through the default.
3. `clashtui setup new` was advertised in help but unreachable (it routed through
   the "existing managed instance" guard), with orphan `v2.setup.new` and
   `v2.migrate.*` routes behind it. Verb and routes removed; help, the wizard hint,
   `docs/INSTALL-LINUX.md` and `docs/DEVELOPMENT.md` no longer promise it.
4. The installed CLI under Node 18 died inside `string-width` with a `SyntaxError`;
   the first fix (import-order guard) provably could not work, because Node parses
   the whole static graph before any body runs. `src/runtime-guard.ts` plus a
   dynamic import of the real entry graph is what fixed it, confirmed here.

Unavailable, and therefore **not** claimed:
- **arm64**: `/proc/sys/fs/binfmt_misc` holds no qemu entries, so arm64 images
  cannot execute here. Registering binfmt is a host-level change and no arm64
  machine exists; `normalizeArch`/release-asset selection is unit-tested only.
- **Full guided setup**: needs systemd, which this container has no way to provide
  honestly; the service-registration flow was exercised only against fakes.
- **Real `sudo` unit registration and a public GitHub download**: the pinned tag is
  not published yet, by design.
- **A clean OS install from ISO**: the container shares the host kernel and was
  prepared by `docker load`, not by an installer.

## Workflow follow-up

- Publish `v0.3.2-alpha.3` only after the user reviews the built preview assets and explicitly requests publication.
- `docs/CLI-USAGE.md` and `docs/TUI-GUIDE.md` still document the retired verbs
  (`profile select/update`, `service restart/stop`, `--config-dir`, sing-box
  records) as available; they are outside task 3.3/3.4's file list, and rewriting
  ~1,000 lines of reference material is a separate decision.
- `src/daemon/main.ts` still accepts `--config-dir=` and falls back to the retired
  config root when `--instance=` is absent (see `inventory.md` §11).
- The daemon still resolves `resolveConfigDir` when neither `--instance=` nor
  `CLASHTUI_INSTANCE` is given; that path reaches the retired XDG root and then
  refuses for want of `instance.json`. Removing the fallback is an operator-visible
  change and is left out of this change (see `inventory.md` §11).
- Keep `ecosystem-radar` separate from this change; fix its six spec gaps and rerun its review before considering it for a later preview.
