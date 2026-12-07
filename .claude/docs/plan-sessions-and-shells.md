# Plan: Sessions view, shell panes and the WSL folder bug

Status: **landed** (2026-12-07), pending the manual Windows and macOS checks in manual-test-checklist.md. Each part below is one or a few commits in the repo's usual style, done in the order
given. When a part lands, its rules move into `decisions.md` (the section named under "Docs"), the checklist and
README follow, and its entry here is ticked. Delete this file when everything has landed.

Checks for every part, as always: `pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e`.

## What is asked, in short

| # | Area | Change |
|---|---|---|
| 1 ✓ | WSL bug | Adding a folder to a workspace does nothing on Windows/WSL (Browse and typing both fail silently). |
| 2 ✓ | Layout | The workspace bar spans the full window width; activity bar, sidebar and main sit below it. |
| 3 ✓ | Sessions view | Only the tabs and their shells: the Projects / Folders / Jira lists and the `+ Session` button go. |
| 4 ✓ | Sessions view | Double-click on a tab or a shell opens one small editor: name and colour. |
| 5 ✓ | Shell pane | The folder in the pane header follows `cd`. |
| 6 ✓ | Shell pane | A new shell (left bar, split) first shows a folder picker; the shell starts once a folder is picked. The picker can add a folder. |
| 7 ✓ | Shell pane | With no Claude Code running in a shell: **Claude Code** (starter prompt, optional) and **Claude Session** (today's New session dialog) buttons at its top. |

---

## 1. ✓ WSL: adding a folder fails silently (done)

### What the user sees
- Browse… → pick a folder → Open: the path field stays empty and nothing is added.
- Typing a path (`C:\…` or `/mnt/c/…`) and pressing Add or Enter: nothing happens.

### What the code does (`WorkspaceItemsDialog.tsx` `DirsSection`, `main/ipc/core.ts` `workspaces:checkDir`)
- **Browse never fills the field, by design.** It calls `pickFolder`, then `add(picked)` at once. On Windows, main
  turns the picked path into a shell path (`hostToWslPath`: `C:\x` → `/mnt/c/x`, `\\wsl.localhost\<distro>\…` →
  `/…`), then `checkDir` runs.
- **`checkDir` refuses all three inputs, for different reasons:**
  - `C:\…` typed: `normalizeDir` only accepts `/…` and `~/…`, so "Type an absolute folder". Main never maps a typed
    Windows path, unlike a picked one.
  - `/mnt/c/…` (typed, or picked from a `C:` drive): exists, but is not under a work folder (those are normally in
    the distro, `~/dev`), so "Not under a work folder".
  - A folder picked in another distro, or on a network share: `fromHostPath` returns `null`, so the dialog returns
    `null` and **nothing at all** happens. No error is shown.
- **Errors are easy to miss.** The error paragraph (`wi-error`) is at the bottom of the modal, under the Jira
  section, so with a project list above it, it is usually below the fold.
- **A rejected IPC call is lost.** `add()` is called as `void add(…)` and `pickFolder(…).then(…)` has no `catch`. A
  throw in main (a `wsl.exe` that hangs past its 5 s `realpath` timeout, or a refused IPC call) becomes an unhandled
  rejection in the page. Nothing is shown.

`realpath` runs `wsl.exe` synchronously in main (`WslHost.realpath`), once for the path and once for each work folder
(`realRoots`). On a cold WSL that can take seconds and freezes the UI while it runs, so "nothing happens" may also
just be slow.

### Fix
1. **Browse fills the field.** Browse puts the picked path into the input and checks it there (same check as
   typing). The user sees what was picked and can press Add or fix it. When `pickFolder` cannot map the folder, it
   says so: return `{ path } | { error: 'This folder is not visible inside <distro>' }` instead of `null`.
2. **Main maps a typed Windows path.** `workspaces:checkDir` runs the input through `host.fromHostPath` first when it
   looks like a drive or UNC path (`C:\`, `C:/`, `\\wsl…`), so `C:\Users\x\dev\app` and `/mnt/c/Users/x/dev/app`
   are the same folder. Pure part (deciding that a string is a host path) in `shared/workspaceItems.ts`, with unit
   tests; the Posix host returns `null`, so nothing changes on Linux or macOS.
3. **The error shows where you typed.** Each section gets its own error line, right under its input row; the
   modal-wide line goes.
4. **No silent failure.** `add` and Browse catch rejections and show "Could not check this folder: <reason>". A busy
   state ("Checking…") on the Add button covers the slow `wsl.exe`.
5. **The work-folder rule stays, with a way out (decided).** A folder outside every work folder is still refused,
   because every launch folder must be under one (decisions.md "Everything happens under a work folder"). The error
   offers **Add as a work folder and continue**: one click adds the folder itself to `settings.workspaceRoots`
   (through `settings:set`, so main checks it as usual), then **retries the action that was refused** (adding the
   folder to the workspace, opening the shell from the picker, or the launch in part 7). No trip to Settings. This
   is one shared helper (`addRootAndRetry(folder, retry)` in the page), used by parts 1, 6 and 7. `/mnt/c/…`
   folders are slow from WSL (9P), so the button's tooltip says so for `/mnt/<drive>` paths.

### Where it happens
**Confirmed: the installed Windows exe** (`WslHost`, the Windows file dialog). Reproduce it there with DevTools open
(an unhandled rejection in the console confirms point 4) before changing anything; the fix is verified there too
(manual checklist), since e2e runs on Linux only.

### Tests
- Unit: host-path detection and mapping before `checkDir` (`C:\x`, `C:/x`, `\\wsl.localhost\d\x`, another distro,
  a Linux path left as it is).
- e2e (`workspace-items.spec.ts`): Browse fills the field (stub `dialog:pickFolder`); each section's error is
  visible next to its input; a rejected `checkDir` shows an error.
- Manual (Windows checklist): pick a folder in `\\wsl.localhost\…` and in `C:\…`; type `C:\…`, `/mnt/c/…` and `~/dev/x`.

### Docs
decisions.md "Workspace items" (typed Windows paths, Browse fills the field); checklist Windows extras.

---

## 2. ✓ The workspace bar spans the full width (done)

Today `.app` is a grid of columns `activity | sidebar | main`, and `WorkspaceBar` is the first child of `<main>`
(`App.tsx`), so the bar starts right of the sidebar.

### Change
- `App.tsx`: render `<WorkspaceBar />` as a direct child of `.app`, before `ActivityBar`.
- `shell.css`: `.app` gets three rows: `var(--wsbar-h) minmax(0, 1fr) var(--statusbar-h)`. The bar is in row 1,
  spanning every column (`grid-column: 1 / -1`). Activity bar, sidebar and main are in row 2, the status bar in row 3.
  `grid-template-columns` (set inline from `sidebarWidth`) stays as it is.
- The sidebar's resize handle and the closed-sidebar layout keep working, since only rows change.
- The toolbar and the resume banner stay at the top of `<main>`, under the bar.

### Tests
`layout.spec.ts`: the bar's left edge is at x = 0 and its width is the window's; the sidebar starts below the bar's
bottom edge. Run `workspaces.spec.ts` unchanged.

---

## 3. ✓ The Sessions view shows only tabs and shells (done)

### Change (`views/SessionsView.tsx`)
- Remove `<WorkspaceItemsPanel />`. The Projects / Folders / Jira lists are no longer shown in the sidebar.
- Remove the `+ Session` button. **Tab** and **Shell** stay. Two equal buttons replace the three, and `.sv-actions`
  becomes `repeat(2, 1fr)`.
- Keep "New Claude session" in the command palette, the shortcut (`newSession`), the empty workspace and the
  `⋯` menu. Only the button goes, so the dialog stays reachable without a shell.

### Where the items still live
- The workspace's menu (right-click on its tab in the bar) → "Projects, folders, Jira…": the same picker dialog.
- The empty workspace's "Add projects, folders, Jira…" button.
- Folders also show in the new folder picker (part 6), with its own Add.
- The Jira view's "Workspace" section is unchanged.

`WorkspaceItemsPanel.tsx` and its CSS (`.ws-items*`) are deleted if nothing else uses them.

### Tests
- e2e `workspace-items.spec.ts` drives the panel's `+` and `×` (`ws-items-add-*`, `ws-item-remove`): move those steps
  to the workspace menu's dialog.
- `ux.spec.ts`, `views.spec.ts`, `launch.spec.ts`: use the palette or the shortcut instead of `open-new-session`
  where they click it.

### Docs
README "Using it", checklist 20 (items are added from the workspace menu or the folder picker).

---

## 4. ✓ Double-click edits a tab's or a shell's name and colour (done)

Today double-click on a row's name starts an inline rename (`InlineEdit` in `SessionsTree.tsx`), and colour is only
in the context menu (`ColorPopover`).

### Change
- A new popover, `ItemEditPopover` (in `components/Overlays.tsx` beside `ColorPopover`, opened through `useUi`
  like it is): a name field (focused, text selected), the colour swatches (a window also gets "⌀ use the tab's
  colour"), and the **Automatic name** checkbox. Enter or a click outside saves; Escape cancels. The name follows
  the same `TitleSchema` check as today, and a change clears `titleAuto` (decisions.md "Automatic names").
- Tree rows (`TabRow`, `WinRow`): double-click anywhere on the row opens it, anchored under the row.
  F2 still renames inline (keyboard), and the context menu keeps Rename and Colour.
- Pane header (`PaneHeader.tsx`): double-click on the title opens the same popover, so a shell edits the same way
  everywhere.
- `useRenaming(kind, id, open)` is held while the popover is open, so automatic names do not move under the cursor.
- Double-click on a window row today also counts as two clicks, so it reveals the window. That stays: reveal on the
  first click, edit on the double-click.

### Tests
Unit: none (UI only). e2e `sessions-tree.spec.ts`: double-click a tab, rename and colour it in one go; same for a
shell row; Escape keeps both; the automatic-name checkbox.

---

## 5. ✓ The pane's folder follows `cd` (done)

### Why it is wrong today
- The header shows `win.cwd`, the **stored** folder. It changes only when something asks main for the live folder:
  a split, New tab, focusing a pane, or the 5 s re-check, which only runs for shells whose name is automatic
  (`autoNames.ts`). A renamed shell's folder never moves.
- Main stores a live folder only when it is under a work folder or the home folder (`acceptLiveCwd`). On WSL,
  `cd /mnt/c/…` is outside both, so even the re-check leaves the old folder. That is the "not accurate at all".

### Change
- **What is shown and what is stored become two things.** Main returns the raw live folder (`readlink`, as today)
  together with the accepted one. The page shows the raw one in the header; main still stores and opens new shells
  only in the accepted one (the rule in decisions.md "New shells open in the live folder" is unchanged).
- **One batched call per tick.** `windows:liveFolders(winIds[])` → `{ [winId]: { live, accepted } }`. On Linux it is
  one `readlink` per pid from `/proc`. Inside WSL it is **one** `wsl.exe` running `readlink /proc/<a>/cwd
  /proc/<b>/cwd …`, with pids from the status snapshot that already runs. On macOS it is one `lsof -a -p a,b,… -d cwd -Fn`.
- **When.** Every 2 s for the shown tab's windows, all of them (not only automatic ones), only while the app is
  visible, and right after a pane gets focus. The automatic-name re-check reads the same results instead of making
  its own calls.
- Hidden tabs are not polled. Their header updates when they are shown.
- The page keeps `liveCwd` per window as page-only state (not saved): it is a display value, and main stays the owner
  of `cwd`.

### Cost
macOS `lsof` costs 50–100 ms per call. Batched, it is one call per tick for the shown tab, so 2 s is acceptable. If
it is not, macOS polls every 5 s. Update decisions.md: "never polled" no longer holds.

### Tests
- Unit: parsing the batched `readlink` / `lsof` output (`tests/unit/live-cwd.test.ts`); shown-vs-accepted.
- e2e `live-cwd.spec.ts`: rename a shell (automatic name off), `cd` into a subfolder, and the header follows within
  a few seconds; `cd /` shows `/` in the header while a split still opens in the stored folder.

### Docs
decisions.md "New shells open in the live folder" (shown vs. stored, the polling, its cost); checklist 18.

---

## 6. ✓ A new shell starts as a folder picker (done: one panel component, not a swap; see decisions.md)

### Behaviour
- **Tab**, **Shell**, Split right / down (pane header, menu, shortcut), the empty tab's "New shell", and the empty
  workspace's "New shell" all open a **folder picker pane** where the shell will be, with no shell running yet.
- The picker lists, in order:
  1. **The source shell's folder**: the live folder of the shell it was split from, or the focused one. It is
     preselected, so Enter keeps today's "new shells open in the live folder".
  2. **The workspace's folders** (`items.dirs`), each with `×` to remove it from the workspace.
  3. **Home** (`~`).
  4. **+ Add folder…**: an inline field with Browse…, using the same checked path as the workspace dialog (part 1).
     An added folder is stored in the workspace's items and opens the shell at once.
- Picking one (click, or Enter on the selection; ↑/↓ move) turns the pane into a shell in that folder, in the same
  place in the layout. Escape or the pane's `×` closes it, and nothing was ever started.
- New tab: the tab is made with one picker pane in it.
- Launches (New session, launch files, ready jobs, the planner, Resume) do not show the picker: they already know
  their folder.

### How (page only; main does not change)
- A picker pane is **not a window**. Main never sees it, so there is no `Win` without a shell, and no state
  migration. The page keeps `pendingPanes: Map<paneId, { tabId, sourceWinId?, direction, parentWinId? }>` in `ui.ts`.
- `TabView` adds dockview panels for the tab's windows **and** its pending panes. The panel component is chosen by
  kind: `terminal` or `folderPicker` (`components/FolderPickerPanel.tsx`). The pane header is the same `PaneHeader`
  with a "New shell" title and only `×`.
- On pick: `addWindow(tabId, { id: paneId, cwd, parentWinId })` with **the pane's own id**. `sync()` then sees a
  window with an id that already has a panel and swaps the component in place: `api.getPanel(id)`, remove, then add
  at the same position via `placement`, or dockview's `updateParameters` plus a component key. Spike this first:
  if an in-place swap is not clean, use remove plus add with `position: { referencePanel: neighbour, direction }`,
  read before the removal.
- The layout saved while a picker is open must not contain it: `setLayout` filters pending panel ids out of
  `api.toJSON()`. Otherwise main would keep a panel with no window, and a restart would show an empty pane.
- `newShellWindow` and `newTabWithShell` (`actions.ts`) become `newShellPane` and `newTabWithPicker`, and the
  `liveCwd` read moves into the picker (it fills option 1). The old functions stay for the callers that know their
  folder (tests, launches).

### Tests
- Unit: the picker's option list (source folder first, no duplicates, home last) as a pure function in
  `src/shared/`.
- e2e: `split.spec.ts`, `shell.spec.ts`, `live-cwd.spec.ts`, `app-shell.spec.ts` need one more step (pick the
  preselected folder: Enter). New cases: Escape leaves no window and no layout entry; + Add folder adds to the
  workspace and opens the shell there; a restart with a picker open shows no empty pane.

### Docs
decisions.md: new section "New shells start with a folder picker", and "New shells open in the live folder" now means
"the preselected choice"; checklist 18 and 20; README "Using it".

---

## 7. ✓ Claude Code and Claude Session buttons on a shell (done)

### Behaviour
- While no Claude Code runs in a shell, the top of its pane shows two buttons:
  - **Claude Code**: a small modal with an optional **starter prompt** (textarea) and the permission mode (the
    default from Settings). "Start" types `claude` into **this** shell, in its live folder, with the prompt if one was
    given. The session name is automatic: `suggestSessionName(folder, branch)`, numbered when taken, so the window
    gets an automatic name like any other.
  - **Claude Session**: today's New session dialog, prefilled with this shell's live folder, and its target set to
    **This shell**, a new option beside the tab choices (decided: the session starts in the shell whose button was
    clicked). That option is the default, and only offered, when the dialog is opened from a pane.
- When Claude Code runs in the shell (`kind === 'claude'` and status `starting`, `busy`, `idle` or `needs-you`), neither
  button shows. They come back when it ends (status `shell`, or `exited` with the shell still there). A resumable
  window keeps its Resume bar, and both buttons show beside it.
- With a program in the foreground (vim, a build), the buttons are disabled, with a tooltip: "The shell is busy".
  A launch only types into a shell at its prompt.
- Place: the pane header's action area (`pane-acts`), as two labelled buttons left of the icons, always visible, not
  only on hover. On a narrow pane they collapse to icons with the labels as tooltips.

### The starter prompt
The prompt is passed by path, not as text in the line (decisions.md "The prompt is passed by path"), so the text has
to become a file:
- `LaunchSpec` gets `promptText` (a string of at most 120 KiB, newlines allowed, refused if it has other control
  characters), exclusive with `promptPath`.
- Main writes it to `<app state dir>/prompts/<winId>-<time>.md` (mode 0600, inside the distro on Windows, through
  `hfs.writeAtomic`) and builds the line with that path, as it does today. The page never names a path to write.
  Files older than 7 days are removed when the app starts.
- The typed line stays visible, and "Press Enter for me" applies as usual.

### Launching into an existing shell
`window.anubis.launch(winId, spec)` already types into a given window. The new parts:
- A page helper `launchHere(winId, spec)` that reads the live folder first (it becomes `spec.cwd`; main checks it is
  under a work folder, as for every launch), then calls `launch`.
- Main marks the window `kind: 'claude'` with its session, as it does for a new window's launch. Check that
  `launcher.launch` sets this for an existing shell window too, and that a split from it still makes a plain shell.
- A shell outside every work folder: the launch is refused with main's message, shown in the modal, with the same
  "Add as a work folder and continue" button as part 1, which then launches.

### Tests
- Unit: `LaunchSpecSchema` with `promptText` (size, control characters, not with `promptPath`); the prompt file's
  path and mode; the automatic session name with numbering.
- e2e (`launch.spec.ts`, with the fake `claude` the e2e already uses): the buttons show on a fresh shell; Claude Code
  with a prompt types `claude … "$(cat '…/prompts/…')"` into that shell; the buttons hide while it runs and come back
  after it exits; Claude Session opens the dialog with "This shell" selected and the folder prefilled.

### Docs
decisions.md "Launching": a new section "A starter prompt becomes a file"; README "Using it" (how to start Claude in
a shell); checklist 6 gets the pane buttons.

---

## Order and size

| Order | Part | Size | Why this order |
|---|---|---|---|
| 1 | WSL folder bug | S | A bug, and part 6's "Add folder" reuses the fixed check. |
| 2 | Full-width workspace bar | S | Independent. Quick. |
| 3 | Sessions view trimmed | S | Needs the items reachable elsewhere (already true via the workspace menu). |
| 4 | Double-click editor | S–M | Independent. |
| 5 | Pane folder follows `cd` | M | Part 6's preselected folder and part 7's launch folder read it. |
| 6 | Folder picker pane | L | The riskiest (dockview panel swap): spike the swap first. |
| 7 | Claude Code / Claude Session buttons | M–L | Uses parts 5 and 6; touches launch validation. |

## Decisions taken (2026-12-07)

1. **WSL bug:** it happens in the installed Windows exe (part 1).
2. **Claude Session target:** the session starts in the shell whose button was clicked ("This shell", part 7).
3. **Folders outside work folders** (`/mnt/c/…`): refused, with a button that adds the folder as a work folder and
   then carries on with what was asked (part 1, point 5).

## Still open

- **Picker on every split:** the plan shows it on every split, as asked. A modifier (Alt+click) or a setting could
  skip it and split straight into the live folder. Leave it out until asked.
