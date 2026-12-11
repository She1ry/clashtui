# Tasks

## 1. Root product pages

- [x] 1.1 Rewrite `README.md` and `README_ZH.md` as concise bilingual product pages, remove both old videos and fork notices, use the approved current TUI screenshot, and preserve matching preview/install boundaries; update documentation checks and verify them with `node test/docs-commands.test.mjs`.
- [x] 1.2 Replace the npm package README's retired direct-write content with the maintained managed-instance workflow and current guide links; include it in command/documentation checks and verify its commands and links.

## 2. Canonical project metadata

- [x] 2.1 Point npm `repository`, `homepage`, `bugs`, `PKG_REPOSITORY`, and the CLI help footer to `She1ry/mihomo-tui`; change the npm `license` field to `MIT` without editing either LICENSE file, and add checks for the canonical URLs and license value.
- [x] 2.2 Reword the install and extension documentation in current product terms; verify current documentation contains no fork-era onboarding claims while retaining the private release and setup boundaries.

## 3. Historical documentation navigation

- [x] 3.1 Retitle and label `docs/UPSTREAM.md` as historical Rust-era provenance, move its link from the current ecosystem section into the history section of `docs/README.md`, and update its check; verify its original source and license provenance remain recorded and the radar source remains unchanged.

## 4. Integration checks

- [x] 4.1 Run `openspec validate reframe-project-identity --strict` and verify the root README screenshot path resolves to the approved PNG.
- [x] 4.2 Run `npm run typecheck` and `npm test` from `packages/clashtui`; resolve any regressions caused by the documentation or metadata changes. Typecheck passed. The first full suite run had 926/928 tests pass; the two failures were TUI pseudo-terminal assertions, and both corresponding files passed when rerun with `TERM=xterm-256color`. The documentation and release-asset suites passed.
