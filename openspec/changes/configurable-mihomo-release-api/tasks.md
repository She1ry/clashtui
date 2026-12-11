# Tasks

## 1. Configure the first-run release source

- [x] 1.1 Wire `CLASHTUI_GITHUB_MIRROR_BASE` from the CLI environment into first-run release resolution and downloads, normalize blank/trailing-slash values, retain direct GitHub defaults, and verify both proxied API and asset requests against a loopback feed.
- [x] 1.2 Add an assembly regression assertion that the built first-run CLI passes its environment to the production release source; mutation-verify the environment wiring by removing it temporarily and observing the test fail.

## 2. Document mirror configuration

- [x] 2.1 Document a one-shot first-run example in the English and Chinese Linux install guides, including that a third-party mirror supplies metadata, digest and asset bytes and therefore becomes part of the trust path; verify the docs command tests pass.

## 3. Validate the change

- [x] 3.1 Run `openspec validate --all --strict`, `npm run typecheck`, and `npm test` from `packages/clashtui`, and report each result separately.
