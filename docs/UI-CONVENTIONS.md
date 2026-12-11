# TUI component and interaction conventions

These rules are implemented by `packages/clashtui/src/tui/design/`,
`packages/clashtui/src/tui/layout.ts`, `packages/clashtui/src/tui/focus.ts` and
`packages/clashtui/src/tui/v2/actions.ts`, and enforced by
`test/tui-design.test.mjs` and `test/tui-baseline.test.mjs`.

The pre-redesign pages (`src/tui/v2/components.ts`, `src/tui/ui.ts`,
`src/tui/shell.ts`) remain during migration only; the rules below are the target
contract and already apply to every new component.

## Semantic tokens, not colors

`SEMANTIC_TOKENS` is the complete vocabulary a page may use:

| token | default (basic ANSI) | used for |
| --- | --- | --- |
| `brand` | magenta, bold | product wordmark, brand block |
| `sectionTitle` | blue, bold | card and dialog titles |
| `focus` | cyan, bold | the focused control/row (`>` marker) |
| `active` | blue | the value currently in effect (`●` marker) |
| `text` | terminal default | body text |
| `muted` | gray | hints, labels, separators |
| `success` | green | completed, healthy |
| `warning` | yellow | pending, stale, needs restart |
| `danger` | red | failed, offline, destructive |
| `upload` | greenBright | upload rate only |
| `download` | cyanBright | download rate only |
| `border` | gray | card and pane borders |
| `disabled` | gray + dim | a control that cannot run |

Rules:

- Defaults are **basic ANSI names**; no `#rrggbb`, no TrueColor, no background.
  An 8/16-color SSH terminal renders the same hierarchy.
- Pages never name a color literal. Only `design/tokens.ts` does, and the test
  scans every other module under `design/` for `fg:`/`bg:`/`color:` literals.
- Components read tokens from `TokenProvider` via `useTokens()`, then
  `tokenStyle(tokens, name)`. A component test can render without a provider
  and gets the defaults.
- `NO_COLOR`, a non-TTY or `TERM=dumb` removes every `fg`/`bg` **and the Ink projection**; bold and dim survive, plus the `>` focus marker and `●`/`*` value marker. A non-UTF-8 locale or `CLASHTUI_ASCII=1` selects the ASCII marker set (`*`, `-`, `^`, `v`).
- `tokenStyle(tokens, name)` returns the style **plus** `color`/`backgroundColor`, the props Ink's `<Text>` actually reads. Ink ignores a `fg` prop silently, so never spread a bare `styles[name]` into `<Text>`: the text renders colorless while the border still looks themed. `fg`/`bg` stay on the object only because `borderColor` readers take `.fg`.
- Review artifacts must keep the rendered color. The preview pipeline maps each SGR foreground to a real fill; a monochrome `.svg`/`.png` is never evidence for this section (`test/tui-previews.test.mjs` asserts it).
- Focus and the active value always use different tokens *and* different
  markers: moving a cursor never implies a saved value.

### Where each role must be visible

Color must reach the **text**, not only a border or box (see
`management-interface → Portable default visual language`). Use this table when
reviewing a render:

| token | must be visible on |
| --- | --- |
| `brand` | the `ClashTui` wordmark, or the compact brand line at 80×24 |
| `sectionTitle` | every card title (`General`, `Traffic & Core`, `Profile & Quota`, `Proxy & Egress`, `Issues & Activity`) and dialog titles |
| `focus` | the focused rail/nav row, focused table row, focused button label, focused field label |
| `active` | the applied profile row, the `●` node currently in use, the active mode value |
| `text` | ordinary `key: value` values and body copy |
| `muted` | labels (`source:`, `checked:`, `pending:`), hints, separators, timestamps |
| `success` | `daemon: online`, `core: running`, `state: applied`, `results: current`, an `ok:` feedback line |
| `warning` | `tun: disabled`, a `(stale)` marker, `pending start`, quota-expiry notes |
| `danger` | a failure line, `daemon offline`, a blocking banner, a destructive confirmation |
| `upload` | the upload rate number only |
| `download` | the download rate number only |
| `border` | card and pane borders, box drawing |
| `disabled` | a disabled control's label and its visible reason |

### `theme.yaml` compatibility

`loadTheme` / `parseTheme` keep the existing file format:
`tabbar.text → brand`, `tabbar.highlight → focus`, and the section's
`title`/`border`/`text`/`muted` → `sectionTitle`/`border`/`text`/`muted`.
Tokens the file does not name keep the new defaults, so an unmodified old theme
stays valid. An optional `semantic:` block overrides individual tokens:

```yaml
semantic:
  active: { fg: blue, bold: true }
```

Use `loadOptionalTheme` + `resolveTokens({theme, env, isTty})` so a missing
`theme.yaml` keeps the new palette instead of the legacy built-in one.
`tokensFromTheme(theme, {color, unicode})` is the theme→token mapping alone,
without reading the environment; `resolveTokens` is what the shell calls.

## Frame and row budgets

`frameLayout(columns, rows, {banner, feedback})` is pure. It assigns every row
to one region before a page renders:

| region | wide ≥120×36 | compact ≥80×24 | narrow ≥60×18 |
| --- | --- | --- | --- |
| banner | 0/1 | 0/1 | 0/1 |
| brand/status | 1 | 1 | 0 (hidden) |
| navigation | rail in content band (20 cols) | 1 row top nav | 1 row page selector |
| content | remainder | remainder | remainder |
| actions | 1 | 1 | 1 |
| feedback | 0/1 | 0/1 | 0/1 |

- `validateLayout(layout)` returns human-readable problems: negative regions, a
  sum that does not equal the terminal height, a missing action row, a wide
  frame that is smaller than 120×36.
- Below 60×18 the frame is `too-small`: three rows only — the current size, the
  minimum, and "no action was submitted; q quits". `AppFrame` renders nothing
  else, so no page can be submitted from an unsupported terminal.
- A page receives `layout.regions.content` and `layout.contentColumns`; it must
  not append a sibling row. `AppFrame` clips every region to its height.
- `cardColumns()` and `splitColumns()` are the only sanctioned way to choose
  multi-column content: 3/2/1 cards by tier, side-by-side list/detail in `wide`
  only. Narrow/compact use a list↔detail round trip.
- `viewportRows(layout, reserved)` returns the rows left for a bounded list
  after its title/action/feedback rows; `LAYOUT_BASELINES` records 120×36,
  80×24 and 60×18 so tests and docs share one constant.
- Resize rebuilds the layout only: current route, focus target, viewport and
  drafts are preserved and no action is submitted.

## Components

| group | components |
| --- | --- |
| frame | `AppFrame`, `NavigationRail`, `TopNavigation`, `NavigationSelector`, `StatusStrip`, `CardGrid`, `SplitPane` |
| content | `SectionCard`, `DataRow`, `StatusBadge`, `Metric`, `MiniChart`, `Table`, `ViewportList`, `ViewportGrid`, `EmptyState`, `Wordmark`, `Line`, `Clip` |
| controls | `Button`, `ButtonGroup`, `TextField`, `SelectField`, `ToggleField`, `FormActions` |
| feedback | `InlineFeedback`, `GlobalBanner`, `ProgressBadge`, `DetailsDialog`, `ConfirmDialog`, `CommandPalette` |

Boundaries:

- A component takes props only: data, focus, semantic state and callbacks. It
  must not import an IPC client, a controller, a workflow or a state writer.
  The test asserts that no `design/` module names a color and that page
  adapters live outside `design/`.
- Every component truncates to its own cell budget with
  `displayWidth`/`truncateDisplay`/`padDisplay` (CJK and combining marks count
  as 2/0 cells). Text is rendered with `wrap="truncate"` so a long English name
  can never grow a row.
- Lists, tables and grids render a bounded window with explicit
  `↑ n more` / `↓ n more` markers. `Table` fits its columns into the pane
  width; it never paints wider than `width`.
- Every control has a visible English label. A disabled control stays visible
  and prints its reason: `(unknown effect)`, `(daemon offline)`. Loading appends
  `…`, failure appends the error. Nothing is hidden just because it is
  unavailable.
- `EmptyState` is required wherever a list can be empty; "no rows" is stated,
  never implied by blank space.
- Dialogs are bounded by `width`/`height` and always show their scroll
  position. `DetailsDialog` exposes `c copy` and warns when the payload may
  contain sensitive diagnostics. `ConfirmDialog` cannot be opened with Confirm
  focused: the caller passes `confirmFocused: false` for destructive actions.
- `@inkjs/ui` is **not** a runtime dependency and must not become one; the
  component system above uses Ink 8 and React 19 directly.

## Actions are one table

`ActionRegistry` (`src/tui/v2/actions.ts`) is the single source of truth. An
entry carries:

- stable `id`, English `label`, `scope` (`global` or a page id);
- `accelerator`/`accelerators` (one visible primary key at most);
- `enabled` + non-empty `disabledReason`;
- `risk`: `immediate`, `impact-aware`, `destructive`, `explicit-save`;
- `target` and the derived `invocationKey` (`id::target`);
- `feedback`: `inline`, `details`, `activity` or `banner`;
- `visible` (default true) and `run()`.

Projections — and only these — are allowed:

| entry point | method |
| --- | --- |
| visible buttons / action bar | `buttons(scope, focusedId)` |
| context footer | `footer(scope, focusedId, {limit})` |
| help overlay | `help(scope)` |
| command search | `search(query, scope)` (never executes) |
| key press | `acceleratorOwner(key, scope)` → `invoke(id)` |
| execution | `invoke(id)` / `invokeShortcut(key, scope)` |

- A key has one owner per scope; two actions in the same scope may not claim
  the same accelerator (`assertUniqueAccelerators`, `acceleratorConflicts`).
  The same key may mean something else on another page (`/` filters nodes on
  Proxies and logs on Logs).
- `hiddenActions()` must stay empty: no action may exist only as a hidden
  letter shortcut. A disabled action still owns its key so pressing it explains
  why.
- `ActionRuntimeMap` isolates progress by `invocationKey`. A second invocation
  of the same key joins the running entry instead of submitting again; a
  failure persists until retried or dismissed, a success may fade.

### Risk policy

| risk | behaviour |
| --- | --- |
| `immediate` | node select, mode switch, profile refresh, exit-IP check, reload-only profile switch: run and report inline |
| `impact-aware` | a switch that changes ports/TUN or needs restart: show the concrete impact first |
| `destructive` | delete profile, stop/restart service, core update/rollback, close-all connections: confirm with Cancel focused |
| `explicit-save` | settings/schedule/script drafts: only Save submits; Esc/Cancel never persists |

## Focus model

`FocusController` (`src/tui/focus.ts`) is the only focus owner. It keeps a scope
stack (`app` plus modals), a region cycle (`navigation → content → actions`) and
one stable target id per region.

| key | owner |
| --- | --- |
| `Esc` | top scope: close the modal (restoring the trigger) or cancel the page layer |
| `Tab` / `Shift+Tab` | region cycle inside the current scope |
| `↑` `↓`, `j` `k` | focused region's list/grid |
| `Enter` | the focused control |
| printable inside a field | that field (including `q`, `?`, `Enter`, `Tab`) |
| printable inside a modal | that modal only — nothing reaches the page behind it |
| `1`–`7`, `?`, `q`, `Ctrl+K` | global: route, help, quit, command search |
| any registered key | the action registered for the current scope |

- Object focus is stored by id (`resolveTarget`), so sorting, filtering or a
  refresh keeps the same object focused; when the object disappears the caller
  clamps explicitly instead of silently focusing another row.
- Closing a dialog restores the control that opened it.
- `KEY_OWNERS` is exported as data: every key appears exactly once, and the
  conventions test fails if that stops being true.

## Portable by default

The interface is English, inherits the terminal background and works without:

- a mouse (every action has a keyboard path through visible controls);
- a Nerd Font (only box drawing, `●`, arrows and ASCII fallbacks are used);
- TrueColor or any 256-color dependency (basic ANSI only);
- terminal-specific key combinations (`Ctrl+K` is an accelerator, never the
  only path).

## Testing contract

- `test/fixtures/tui-fixture.mjs` provides the frozen clock (`FIXED_NOW`), fixed
  data, `RequestRecorder`, `FixedBackend` (127.0.0.1:0), `fixedIpcClient`,
  `isolatedEnv`/`assertIsolatedEnv` and `renderFrame`. `renderFrame` returns the
  **last synchronized Ink frame** normalized to its final cell grid; earlier
  intermediate frames are discarded.
- Every fixture assertion about side effects goes through the recorder
  (`assertIdle`, `assertOnly`, `assertReadOnly`). Browsing, focusing, scrolling
  and resizing must produce no request.
- `test/tui-baseline.test.mjs` records the pre-redesign contract (page order,
  number keys, letter shortcuts, action ids, request routes, layout budgets) and
  is the change detector for tasks 4.8/5.5.
- `test/tui-design.test.mjs` covers tokens, layout, every primitive/control,
  action projections and the focus matrix through real Ink frames.
- Golden updates are explicit (a command), never a side effect of `npm test`;
  PNG previews are review artifacts, not a cross-machine pixel oracle.

## Legacy adapter (migration window)

`InputRouter` is a thin compatibility adapter over `FocusController` for the
pre-redesign shell and its tests. `src/tui/ui.ts` (`SemanticTone`,
`ViewportList`, `FocusStack`) and `src/tui/shell.ts` (`layoutFor`) remain for the
legacy pages only; new code uses the modules above. Task 5.5 removes the
duplicate global task/notice, the `SHORTCUT_HINT` string and the retired letter
shortcuts from the production entry point.


## Migrated pages (redesign phase 6)

The four remaining pages use the same `PageScreen`/`Chrome` regions, status
strip, action bar, blocked banner and feedback row as Overview, Proxies and
Profiles. Their invariants:

- **Connections** (`4`): responsive table plus detail pane; the object focus is
  a connection id, so refreshes and filters never move it. `x` closes one
  connection immediately; `X` closes all only after a confirmation whose
  default focus is Cancel. A failed read keeps the last snapshot, marks it
  `snapshot stale` and keeps the detail readable.
- **Logs** (`5`): bounded viewport over the manager's snapshot. `space` toggles
  pause/follow, `j`/`k` scroll back while paused, `/` filters locally, `c`
  clears **only the local view** — the daemon's history and the running state
  are never deleted. High-rate updates never steal focus or the scroll offset.
- **Activity** (`6`): durable operation list with an `all/active/failed/succeeded`
  filter (`f`), a bounded detail view (`Enter`, scrollable, explicit `c` copy),
  and `Cancel` only while the selected operation is queued/running; the action
  bar shows the disabled reason otherwise. Closing the detail never cancels,
  and a terminal state is never overwritten by an ordinary success notice.
- **System** (`7`): grouped Instance / Core & Service / Network / Settings /
  Doctor. Stop, restart, update and rollback always confirm with Cancel
  focused; a mode switch runs immediately (`m` cycles rule → global → direct);
  the settings draft submits only through `Enter` Save and states
  saved/applied/pending-restart explicitly.

Shared navigation (task 6.5): the rail, the compact top navigation, the 60×18
selector, the number keys and the command search all read the same
`PAGE_TABLE`; each page remembers its focused object across navigation, and an
open modal consumes every key, so typing in the command search or a filter
never drives the page underneath.


## Subscription refresh

The daemon runs one `RefreshScheduler` (60 s tick). A profile refreshes
automatically only when it is a **URL subscription** with
`schedule.enabled=true`, an interval and a `nextDueAt`. The scheduler calls the
same refresh use case as a manual refresh (`mode: automatic`), so an active
profile that only needs a reload is applied immediately, a candidate that needs
a restart is saved as `pending_restart` (never auto-restarted), and an inactive
profile only stores the new generation. Local `file` profiles are not
refreshable: the router refuses a schedule for them and the TUI disables the
edit/save actions with that reason.

## Managed roots and the classic CLI

A config root containing `instance.json` is owned by its daemon. The classic
CLI refuses direct `service`/`profile` writes there and points at
`--instance=<DIR>` (or `CLASHTUI_INSTANCE`); `mode` and `profile list` are
routed through the daemon, and plain `clashtui` on a managed root opens the
daemon-backed shell instead of the legacy direct-config TUI. Only an
unmanaged (pre-daemon) root keeps the classic direct-write behaviour.

## Review remediation (post-acceptance)

The external review of the redesign found six spec gaps and eight standards
items. Fixed with tests in this change:

- schedule edits carry `expectedRevision`; the daemon rejects missing or stale
  revisions with `invalid_request` / `revision_conflict` (the app query string
  now reaches the application router, which also fixes log filters and
  `doctor?network=1`);
- the TUI and every CLI command handshake before use; the app skips the
  activation plan on a daemon that does not advertise it;
- Pages install the TokenProvider, the app resolves tokens with the real TTY
  state and an optional `theme.yaml`;
- tier policy comes from `cardColumns`/`splitColumns` in all five pages;
- help uses `registry.help(route)` and overlay scope goes through
  `FocusController.openModal/closeModal`;
- deduplication keys include the target identity (profile/node/operation);
- `system.rollback` is reachable from the bar, help and search;
- Profiles exposes the override workflow (import/bind/disable/preview);
- duplicate React keys in Activity/StatusBadge are gone;
- action metadata, page membership and accelerator ownership live in one
  `src/tui/app/actions.ts` table (the handler map is keyed by the same ids and a
  missing handler now throws instead of silently doing nothing);
- node status text/tone come from one descriptor map in `proxies.ts`
  (Repeated Switches resolved).

Still open (tracked, not claimed complete):

- `setup` and `migrate` entry points: the CLI maps them to `/setup/*` and
  `/migrate/*`, but the application router does not implement those routes.
  `SetupService` and `MigrationService` exist, yet the service cutover adapter
  is not assembled, so this needs its own change rather than a half-wired
  route;
- `src/tui/app/app.ts` is still a large orchestration component (loading,
  polling, actions, input and rendering); the action tables were converged, but
  the component itself still needs a hook/module split (Divergent Change).
