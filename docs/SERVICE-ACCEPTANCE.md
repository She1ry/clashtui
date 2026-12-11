# Service lifecycle acceptance (sandbox evidence)

Date: 2026-12-11. Host: Linux `6.8.0-124-generic`, systemd (degraded user
manager), no OpenRC. This records **static and sandbox** evidence only; it is
not a production cutover and did not install a production unit, enable a
service at boot or touch a live clashtui instance.

## Automated acceptance matrix

The final isolated acceptance run completed successfully on Linux `x64`:
clean `npm ci`, typecheck, the full package suite, tarball creation, isolated
prefix installation of `clashtui` and `clashtui-daemon` `1.0.0`, and installed
TUI PTY acceptance (`40/40`). Storage fixtures, package fixtures/goldens, and
UI preview baselines were unchanged.

The CI workflow now defines these clean-checkout jobs:

- Typecheck and the full Node test suite on Ubuntu 24.04 `amd64` and `arm64`,
  each with Node.js 22 and 24.
- Build, pack, and isolated-prefix install smoke checks on Ubuntu 24.04
  `amd64` and `arm64` with Node.js 24. The `amd64` tarball is the artifact
  consumed by the release workflow; both architectures independently validate
  packaging and installed CLI/daemon entries.
- Full typecheck, test, package, and isolated-prefix install smoke checks in an
  Alpine Node 22 container using musl and the image's default BusyBox `flock`.
  The suite runs as the unprivileged `node` user; OpenRC selection and service
  commands are covered by isolated fixtures. This container does not boot
  OpenRC, so it does not establish native OpenRC runtime behavior.

The suite checks the executing architecture against the selected Mihomo asset
name and checksum, and exercises the shell startup-entry supervisor with
temporary manager/core processes. The production daemon assembly test verifies
schedule updates through the API used by the TUI are written to the same YAML
file. The clean acceptance script hashes storage fixtures, package
fixtures/goldens, and UI preview baselines before and after the run. These
The first public run, [#48784102837](https://github.com/She1ry/clashtui/actions/runs/48784102837),
passed all four Node-version/architecture jobs and both package jobs. Its
Alpine job found that GNU-only `flock -w/-E` options were unsupported by
BusyBox, the root-run container bypassed a permission-mode check, and the
bootstrap fixture's isolated `PATH` missed Alpine's `sed` under `/bin`. The
lock adapter now uses BusyBox-compatible flags with a parent-enforced timeout;
Alpine acceptance runs as `node`, and the fixture resolves tools through its
actual `PATH`.

The first follow-up, [#48789556766](https://github.com/She1ry/clashtui/actions/runs/48789556766),
passed all Node-version/architecture and package jobs and confirmed the lock
fix; it exposed the fixture's `/usr/bin` lookup. The latest run,
[#48790529657](https://github.com/She1ry/clashtui/actions/runs/48790529657),
passed all seven jobs: four TypeScript matrix jobs, both package jobs, and the
Alpine musl job. The local full suite passed 969/969 after the lock change,
and the bootstrap fixture test passed after its path fix.

## Static units

`renderSystemdUnit` produced temporary manager/core units under `/tmp` with a
temporary instance root and `/bin/sleep` as a harmless executable. Both passed:

```bash
systemd-analyze verify /tmp/clashtui-check-manager.service /tmp/clashtui-check-core.service
```

The verifier exited `0` (one unrelated host unit warning was printed). The
templates contain no `Requires=`, `BindsTo=` or `PartOf=` relationship between
manager and core, and both use role-scoped `ReadWritePaths`.

OpenRC templates were rendered and checked by `test/services-core.test.mjs`, but
**OpenRC was not run in this environment** because `rc-service` is absent. No
OpenRC runtime success is claimed.

## Runtime independence sandbox

Two transient **user** units were started with `systemd-run --user` and
`/bin/sleep 30`; they are not the generated units and do not run a proxy:

```bash
systemd-run --user --unit=clashtui-accept-core-<ts> --collect /bin/sleep 30
systemd-run --user --unit=clashtui-accept-manager-<ts> --collect /bin/sleep 30
systemctl --user stop clashtui-accept-manager-<ts>
systemctl --user is-active clashtui-accept-core-<ts>   # active
```

Observed: manager `active` → `inactive`, core stayed `active`. Stopping the
core afterwards made it `inactive`. This demonstrates the sandbox lifecycle
independence and does not claim a Mihomo core restart/reload occurred.

## Install, migration and rollback scope

- `npm run accept` performed a clean-copy `npm ci`, full test/PTY suite,
  tarball pack, isolated-prefix install and installed-binary PTY run. It
  verified both `clashtui` and `clashtui-daemon`, unchanged fixtures and no Rust
  build path.
- `test/services-core.test.mjs` covers fixed argv, non-interactive privilege
  refusal, journal-driven core install/update/rollback and recovery statuses.
- `test/migration.test.mjs` covers plan fingerprinting, staging validation,
  failed cutover restore and `recovery_required`; it never stops or starts a
  real service.
- No production instance migration, service install/removal, boot enable or
  package update was performed. Those remain explicit user actions.

## Limits

- Generated units were verified statically and sandbox independence was tested
  with transient sleep units, not with a real Mihomo core or root-managed
  system units.
- OpenRC runtime behavior is unverified here and is marked as such.
- No claim is made that the sandbox result proves anything about a production
  host: the release performs no service cutover at all, so none is required.
