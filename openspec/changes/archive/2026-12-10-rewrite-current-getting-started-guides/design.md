# Design

## Context

The maintained installation path is a Node.js package on Linux that creates a managed instance. The source of truth for commands and safeguards is `docs/INSTALL-LINUX.md`, `docs/CLI-USAGE.md`, `docs/TUI-GUIDE.md`, and the live `guided-installation` and `managed-mihomo-installation` specs.

## Goals / Non-Goals

**Goals:** Make both guides equivalent in coverage, use copyable commands that match the supported CLI, and explain where to find fuller operational details.

**Non-Goals:** Change application behavior, add support for retired runtimes, rewrite README feature claims, or alter historical CHANGELOG entries other than their repository links.

## Decisions

- Organize both guides in the same order: prerequisites and install, first-run setup, instance selection, daily TUI workflow, CLI examples, safe upgrades/backups, and troubleshooting.
- Use the existing command and behavior contracts as the source of truth; link to the detailed install, CLI, and TUI references instead of duplicating every option.
- Describe legacy files only to say they are not imported or deleted. Do not provide operational instructions for retired config roots or sing-box.
- Replace the owner/repository component in every CHANGELOG compare URL while preserving the historical tag pairs.

## Risks / Trade-offs

- Commands can drift after the rewrite → link to the maintained references and validate examples against their documented command forms.
- A translation can omit an operational distinction → keep section order and command intent parallel between English and Chinese.

## Migration Plan

No runtime migration is needed. Replace the two guides and compare-link owner, then run strict OpenSpec validation and a targeted scan for retired commands and repository URLs.
