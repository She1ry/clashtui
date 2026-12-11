# Tasks

## 1. Rewrite the user guides

- [x] 1.1 Rewrite `docs/getting_started_en.md` around the supported managed Linux workflow; verify its install and command examples against `INSTALL-LINUX.md`, `CLI-USAGE.md`, and `TUI-GUIDE.md`, and scan out retired commands and paths.
- [x] 1.2 Rewrite `docs/getting_started_zh.md` with matching sections and behavior; verify it covers the same supported steps and contains no retired workflow instructions.

## 2. Correct repository links and validate the change

- [x] 2.1 Update every CHANGELOG compare link to `She1ry/mihomo-tui` while preserving tag pairs; verify no compare URL points at another repository.
- [x] 2.2 Run `openspec validate --all --strict` and inspect change status to confirm all required planning and implementation tasks are complete.
