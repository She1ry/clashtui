# Design

## Context

The maintained product is the TypeScript managed-instance CLI/TUI for Mihomo on Linux. Current install and usage details already live in `docs/getting_started_en.md`, `docs/getting_started_zh.md`, and `docs/INSTALL-LINUX.md`; the root READMEs can direct readers there. The selected current TUI preview is `docs/ui-previews/optimize-tui-daily-experience/daily-overview-120x36-normal.png`.

Repository history has links to `docs/UPSTREAM.md`, and `docs-commands.test.mjs` asserts that the historical origin is recorded there. The ecosystem radar intentionally monitors `JohanChane/clashtui` as an external project. Those references serve history and monitoring, not current product identity.

## Goals / Non-Goals

**Goals:**

- Give the root README pair one consistent, concise product-page structure and remove the old embedded videos.
- Make the npm package README, package metadata, generated version metadata, and CLI help lead to the maintained repository and current install path.
- Keep historical provenance accessible without presenting it as current usage guidance.
- Keep the preview tag, private release access, checksum verification, no-import behavior, platform scope, and TUN boundary accurate.

**Non-Goals:**

- Change runtime behavior, release packaging, service setup, or proxy configuration.
- Remove the original MIT notice, rewrite old changelog links, or remove the external repository from the ecosystem radar.
- Generate new screenshots or change approved visual baselines.

## Decisions

1. **Use a short product landing page at the repository root.** Include the current screenshot, a direct description, a small feature list, platform/runtime requirements, the current preview install path, and links to full guides. Keep command references and troubleshooting in the existing guides. This avoids maintaining two full copies of the same manual.

2. **Reuse the approved daily-console PNG.** It represents the current Chinese-default TUI. Reuse it in both README languages with alt text that explains the screenshot; do not present the older English redesign preview or old videos as current product media.

3. **Treat `She1ry/mihomo-tui` as the canonical repository identity.** Update npm `repository`, `homepage`, and `bugs`, plus `PKG_REPOSITORY` and the CLI help footer. Keep the `clashtui` package and command names unchanged.

4. **Declare the npm package MIT and preserve license files exactly.** The user selected MIT to match the two existing MIT license texts. No copyright lines or license text are edited.

5. **Keep provenance, but move it out of current navigation.** Retain `docs/UPSTREAM.md` and its path for historical links; retitle and label it as a Rust-era origin record, and move its link from the current ecosystem section into the documentation index's history section. Leave archived changelog references and the radar source intact.

6. **Update documentation checks with the content.** Keep preview-boundary and command-parsing coverage, update historical-document assertions, and add checks that current entry points use the canonical repository and do not reintroduce fork-era user-facing framing.

## Risks / Trade-offs

- **[Risk]** A concise root README may omit details a reader needs before installation → retain the preview, private-access, checksum, no-import, and platform notes, and link directly to the full install guides.
- **[Risk]** A Chinese UI screenshot in the English README may surprise English readers → label it as the current interface preview and retain the English language switch and English guide link.
- **[Risk]** Package metadata and embedded CLI links can drift again → cover the canonical URL and MIT package declaration in documentation/metadata checks.

## Migration Plan

No runtime migration or deployment is required. Update the documentation, package metadata, and help link together; run strict OpenSpec validation and the repository typecheck/test gates. Reverting the change restores the previous documentation and metadata without touching user data or services.
