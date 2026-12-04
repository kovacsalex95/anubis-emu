# B. Architecture cleanup

**Goal:** one owner for each piece of state, no copy-pasted helpers, `main/index.ts` reduced to wiring, comments that
explain instead of pointing at missing documents.

**Depends on:** nothing. **Blocks:** C, D, F.

## 1. Shared helpers
- `src/main/fsutil.ts`: `realOrNull(p)`, `isWithin(child, root, { allowEqual = false })`. Replace the copies in
  `meta/bridge.ts`, `sessions/readyJobs.ts`, `launch/validate.ts` (validate allows equality; the others do not; keep
  that difference explicit via the option).
- `src/main/launchFiles.ts`: `specOf(card)` (bridge and readyJobs have the same function) and
  `markHandled(store, file)` (same 5000-entry ring in both).
- Renderer `src/renderer/src/tabs.ts`: `tabForProjectKey(key)` replacing `meta.ts:tabFor` and
  `treeActions.ts:tabForKey`. META's tab has no `projectKey` (today only one of the two copies does that).

## 2. Main owns windows
Today main learns about a new window only from the page's next layout save, so `pty:open` must wait for `whenSaved()`
and every launch calls `persistNow()` first: an ordering rule nobody enforces.

- IPC `windows:create(req)` with `req = { tabId, tab?: { id, title, color, projectKey? }, cwd, title, projectKey?,
  parentWinId? }`. Main: creates the tab if `tab` is given and missing, checks `tabId` exists, `cwd` absolute (else home),
  appends the window (kind `shell`), validates the parent, returns the `Win`. Window ids stay page-generated (`IdSchema`)
  so dockview placement can be prepared before the answer.
- IPC `windows:close(winId)`: removes the window, closes its pty, drops children's `parentWinId`.
- `mergeLayout` (stateMerge.ts) keeps only windows main already knows (unknown ids dropped), and only updates page-owned
  fields: title, colour, tabId (move), parentWinId, order. Tabs from the save are kept as today (the page owns tabs and
  their layout); a window whose tab disappears is dropped and its pty closed.
- Renderer `addWindow` becomes async (`createWindow(opts): Promise<string>`) and adds the returned `Win`. `closeWindow`
  calls `windows:close`. Remove `whenSaved()` from `terminals.ts:openPty` and `persistNow()` before launches
  (`launch.ts`, `treeActions.ts`, `actions.ts`).

## 3. Main owns settings
Today the page owns `ui`, `projects` and `jira.hidden` and main the rest; `store.ts:setSettings` merges by hand so a
pending debounce is not undone.
- Main pushes `settings:changed` (whole `Settings`) after every change (`settings:set`, `jira:setSettings`).
- Renderer: `setUi`/`setProjectsSettings`/`setJiraHidden` update locally and send at once. Sidebar width: update locally
  while dragging, send on pointer-up (and on keyboard step).
- `setSettings(s)` just replaces. Delete `scheduleSettings` and the merge.

## 4. Defaults from main
`shared/state.ts` computes `DEFAULT_DEV_ROOT` from `process.env.HOME` with a `/home/user` fallback, in code the page also
loads. Make `makePersistedStateSchema({ devRoot, metaRoot })` (and `makeSettingsSchema`); main builds it with the
Host's defaults (D) — until D, `homedir()`. Shared code holds no defaults that depend on the machine.

## 5. Split `main/index.ts`
- `main/app/services.ts`: `createServices({ userData, crypto })` returns `{ store, ptys, status, launcher, meta, jira,
  readyJobs, host }`. No module-level `let`s.
- `main/app/lifecycle.ts`: main window creation, quit flow (`blockingWindows`, `askQuit`, `mayQuit`), notifications.
- `main/ipc/core.ts`: pty, state, windows, settings, dialog, clipboard, app info; `registerJiraIpc`,
  `registerSessionsIpc`, `registerViewsIpc` take `Services`.
- `main/index.ts`: sandbox, single-instance, ready → services → IPC → window.
- Rename `ExtIpcDeps` → `Services` (delete `extIpc.ts`).

## 6. Comments, names, docs
- Replace ticket-like codes in code and tests with words; long reasoning goes to
  `.claude/docs/decisions.md` (named sections).
- Name test files by feature (`shell-groundwork`, `ready-jobs`, `views-model`, `app-shell`, `split`, …).
- README: a short "Security model" section (see decisions.md "Security boundary").

## Tests
- `tests/unit/state.test.ts`: `windows:create` rules (missing tab, tab created atomically, bad parent dropped), layout
  save drops unknown windows and cannot change `cwd`/`kind`/`claude`.
- Existing tests keep passing with renamed files.
