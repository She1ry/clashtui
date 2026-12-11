# Design

## Context

First-run setup assembles a `ReleaseSource` in the CLI and currently uses the public GitHub API and asset URLs. The release resolver accepts an API base, and the core maintenance flow verifies the downloaded archive against the release digest before checking the executable identity and candidate configuration.

## Goals / Non-Goals

**Goals:**

- Let the first-run CLI select a GitHub reverse-proxy base through `CLASHTUI_GITHUB_MIRROR_BASE` for both metadata and asset downloads.
- Preserve the official API default and the existing core validation pipeline.
- Make the setting available to a normal interactive CLI process without editing installed files.

**Non-Goals:**

- Configuring a conventional forward HTTP proxy.
- Adding a local/offline core import workflow.
- Changing the API source used by the long-running daemon's later core maintenance commands.

## Decisions

- Pass the startup environment already selected by the CLI into the production core-source factory. Normalize the configured mirror base, then prefix both the GitHub API URL and official GitHub release asset URLs with it; an absent or blank value keeps direct GitHub URLs.
- Rewrite only HTTPS URLs whose host is `github.com` for the core asset request. Keep the upstream asset path and tag intact so mirror URL construction cannot silently select a different release file.
- Add no dependency. Existing `createGithubReleaseSource` and `CoreMaintenance` already support the required URL and verification behavior.
- Document the configured endpoint as a trust choice. Recommend HTTPS and a mirror the operator trusts; the mirror can control both release metadata and the digest used to verify the downloaded bytes. The app sends no GitHub credentials to the mirror.

## Risks / Trade-offs

- A stale or malicious mirror can return an old release or replace metadata, the digest, and the bytes together. The operator must choose an HTTPS endpoint they trust and should verify the returned tag. No GitHub credentials are sent.
- The mirror must support both the GitHub REST API path and proxied release asset paths. A download-only mirror is insufficient for first-run setup.

## Migration Plan

No stored data changes. Users can set `CLASHTUI_GITHUB_MIRROR_BASE` for a single first-run invocation and unset it afterward. Leaving it unset retains current behavior.
