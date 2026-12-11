# AGENTS.md — working rules for this repository

For any agent or collaborator working in this repo. **Read this page first**, then
the domain document that matches your change.

## Make sure the change has a basis

- Behavioral changes start from `openspec/specs/`: those are the **live
  contracts**. An idea that contradicts one either changes the contract (open a
  change) or is dropped.
- Anything cross-file, behavioral, storage-related or UI-related goes through
  OpenSpec: `openspec new change <kebab-name>` → proposal / specs / design /
  tasks → `openspec validate --strict`.
- A pure defect fix may be committed directly, **but the message must state the
  root cause** (what was seen → the real break → why this fix).
- Domain docs: `docs/DEVELOPMENT.md` (layout, build), `docs/V2-DATA-MODEL.md`
  (state/generation), `docs/DAEMON-PROTOCOL.md` (IPC), `docs/PROFILE-FORMATS.md`
  (overrides, generation), `docs/CLI-USAGE.md`, `docs/TUI-GUIDE.md`.

## Read before you touch

**[`docs/PITFALLS.md`](./docs/PITFALLS.md) is required reading**; each entry carries the
evidence that makes it checkable. The ones most likely to repeat:

1. An optional dependency or probe that nothing wires fails **silently** — every
   assembly change needs an assembly-level test.
2. Adding a field to `state/current.json` means bumping `schemaVersion` (the
   parser rejects unknown keys) — policy data belongs in a sidecar.
3. A reported conclusion needs evidence; if you cannot separate the facts, report
   them separately instead of merging them into one "pass".
4. Golden frames and visual baselines are **never regenerated silently** (see
   below).

## Hard rules

- **`git add -A` / `git add .` are forbidden**: this workspace often hosts
  parallel sessions. Stage explicit paths only and re-read `git status
  --porcelain` before committing.
- **Never rewrite a visual baseline silently**: goldens change only through
  `CLASHTUI_UPDATE_GOLDEN=1 node --test test/tui-prototypes.test.mjs` (or the
  matching file), and that is the user's call.
- **Do not touch the live environment on your own**: installing, restarting
  services, changing the real proxy configuration or writing to the real instance
  requires an explicit request. Tests and acceptance run in temp dirs against a
  loopback fake backend (see `isolatedProcessEnv` in `packages/clashtui/test/helpers.mjs`).
- **Mutation-verify every fix**: remove the fix temporarily, watch the target test
  fail, restore it.
- **Honesty first**: state, failure reasons and validation verdicts come from
  evidence only; when something cannot be known, say "unavailable" rather than
  filling the gap with a default or a success message.
- Live probe/acceptance scripts live in `/tmp` or are listed in
  `.git/info/exclude`; they never enter the repository.

## Release handling

- When the user asks to publish a release, handle the version tag as part of the
  release work. Do not ask the user to create or push the tag themselves.
- Follow [`docs/RELEASE.md`](./docs/RELEASE.md): confirm the package version,
  changelog entry, checks and bootstrap `PINNED_TAG` agree with the intended
  release tag (`v<version>`, with a prerelease suffix when appropriate).
- A new `v*` tag pushed to `origin` triggers `.github/workflows/release.yml`;
  pushing `main` alone does not. `workflow_dispatch` takes an existing tag.
- Check local and remote tags before creating one; never move or force-push an
  existing release tag. Verify the resulting release workflow before reporting
  publication as complete.
- This delegation applies to an explicit release/publish request, not to an
  ordinary commit or branch push.

## Before you finish

```bash
cd packages/clashtui
npm run typecheck          # tsc --build tsconfig.json
npm test                   # builds first, then runs test/*.test.mjs
```

- Install: `node scripts/install-linux.mjs --prefix "$HOME/.local"`; afterwards
  `clashtui --version` must not contain `-dirty`.
- Archive: `openspec archive <change> --yes` syncs the delta into
  `openspec/specs/`; `openspec validate --specs` must then pass in full.

## Memory

Cross-session conclusions go to engram (`mem_save` / `mem_update`): keep one topic
per subject and use `mem_update` for the same topic, recording superseded facts as
history inside the content instead of leaving two competing "current truths".
Write goals, steps and success criteria there — not process logs.
