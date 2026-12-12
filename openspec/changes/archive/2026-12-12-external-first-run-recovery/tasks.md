# Tasks

## 1. Initialize and validate the runtime

- [x] 1.1 Add a visible runtime-initialization step to setup; create a private bootstrap YAML with the selected endpoints and a generated secret, point `runtime/current` at it, and verify new setup and resumed setup tests pass.
- [x] 1.2 Preserve regular runtime files at a plan-listed backup path when no profile is active; block dangling, out-of-instance, and active-generation repairs; verify regular-file, dangling-link, out-of-instance, and valid-link cases in setup and launcher tests.
- [x] 1.3 Verify a fresh external instance can start the manager and fake Mihomo with no profile, and that the production secret reader accepts the bootstrap secret without exposing it; run the production assembly and foreground-launcher tests.

## 2. Keep core executable paths service-compatible

- [x] 2.1 Point `bin/current` at the version directory during install and rollback; verify first install, update, and rollback assert `bin/current/mihomo` exists (`node --test test/services-core.test.mjs`, passed before this change was opened).

## 3. Explain no-init use and install paths

- [x] 3.1 Report external setup steps as manual/not started, print copyable launcher and second-terminal TUI commands, distinguish terminal detachment from reboot startup, show release-resolution and installation progress, and verify the scripted wizard output tests.
- [x] 3.2 Clarify temporary and persistent PATH setup in the installer and English/Chinese Linux install guides without editing user profiles; verify bootstrap output tests and documented commands.

## 4. Validate the complete setup flow

- [x] 4.1 Run `npm run typecheck`, `npm test`, `npm run accept`, `openspec validate --strict`, and after archiving `openspec validate --specs`; record each result separately.
