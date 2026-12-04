# A. Keys and correctness

**Goal:** app shortcuts never leak bytes into a terminal, plain Ctrl keys belong to the shell, macOS uses Cmd, and the
small correctness bugs from the review are fixed.

**Depends on:** nothing. **Blocks:** F (palette and menus read the shortcut table), E (zoom keys).

## 1. Shortcut table and matcher

Problem: `App.tsx` listens in the capture phase and calls `preventDefault()`, but xterm's keydown handler ignores
`defaultPrevented`. Ctrl+3 switches view *and* sends ESC (xterm maps Ctrl+3 → 0x1b), interrupting a Claude turn; Ctrl+B
toggles the sidebar *and* sends ^B (tmux prefix, readline, Claude Code).

- New `src/shared/shortcuts.ts`:
  - `type Platform = 'darwin' | 'linux' | 'win32'`; `type ShortcutId = 'newSession' | 'splitRight' | 'splitDown' |
    'toggleSidebar' | 'view1' | 'view2' | 'view3' | 'nextTab' | 'prevTab' | 'copy' | 'paste' | 'find' | 'zoomIn' |
    'zoomOut' | 'zoomReset' | 'palette'`.
  - One table per platform. Linux/Windows: Ctrl+Shift for everything (T, E/N, O, B, 1/2/3 by `e.code` `Digit1…`, C, V, F,
    P), Ctrl+PageDown/PageUp for tabs, Ctrl+Shift+= / Ctrl+Shift+- / Ctrl+Shift+0 for zoom (plain Ctrl+- is readline's undo). macOS: Cmd+T, Cmd+D, Cmd+Shift+D, Cmd+B,
    Cmd+1/2/3, Cmd+Shift+] / [, Cmd+C, Cmd+V, Cmd+F, Cmd+= / - / 0, Cmd+Shift+P.
  - `matchShortcut(e: KeyLike & { code: string }, platform): ShortcutId | null` (keydown only).
  - `shortcutLabel(id, platform): string` ("Ctrl+Shift+T", "⌘T").
- Platform reaches the page through `window.anubis.app.platform` (a constant set in the preload from `process.platform`).
- `App.tsx`: the keydown listener dispatches by id (drop the hand-written `if` chain and `VIEW_KEYS`).
- `terminals.ts` `attachCustomKeyEventHandler`: if `matchShortcut` returns an id, return `false` (xterm sends nothing).
  Copy/paste/find run here (as today) since they need the terminal. Shift+Enter handling stays first.
- Every tooltip/aria-label that names a key uses `shortcutLabel` (ActivityBar, SessionsView, PaneHeader, SearchBar).

Acceptance: in a focused shell running `cat -v`, every app shortcut prints nothing; Ctrl+B, Ctrl+3 print `^B`, `^[`
(they now belong to the shell).

## 2. Tab order
Ctrl+PageUp/PageDown and `StatusBar.firstWith` walk `st.tabs` (creation order) while the tree shows `sortedTabs()`
(manual order). Use `sortedTabs` from `src/shared/sessionsTree.ts` in both.

## 3. Clear the line before typing
`launcher.ts` and `meta/bridge.ts` send `CTRL_U` before a typed line. Bash's Ctrl+U deletes only left of the cursor.
Add `CLEAR_LINE = '\x05\x15'` (Ctrl+E then Ctrl+U) in `launch/quote.ts` and use it in both places.

## 4. Busy shell = foreground process, not children
`Launcher` refuses when the shell has any child, so `sleep 100 &` blocks launches. The right test is "the shell is the
terminal's foreground process". Linux/macOS: node-pty's `pty.process` is the foreground process name; the shell is idle
when it equals the shell's basename. Add `PtyManager.foreground(winId)`; Launcher uses it through an injectable
`isShellIdle(winId)` (D moves this into the Host). Keep the old test as the fallback when `process` is empty.

## 5. Shell families
`shQuote` is POSIX single-quoting; fish needs `\'` and `\\` inside single quotes. `"$(cat …)"` works in fish ≥ 3.4.
- `quote.ts`: `quoteFor(family, s)`; `type ShellFamily = 'posix' | 'fish'`; `shellFamily(shellPath)`: bash, zsh, sh,
  dash, ksh, mksh, yash → posix; fish → fish; anything else → `null`.
- `buildCommand(spec, sessionId, family)`; launcher passes the window's family (from `PtyManager`, which knows the
  shell it spawned). Unknown family → launch error "launch lines need bash, zsh or fish (this shell: nu)".

## 6. Jira pagination
`mySprint` asks for 100 issues and silently stops. `/rest/api/3/search/jql` returns `nextPageToken` and `isLast`: loop
until `isLast` or 500 issues, pass `nextPageToken` in the body. `JiraSprint` ok-case gains `truncated: boolean`; the Jira
view shows "showing the first 500" when set.

## Tests
- `tests/unit/shortcuts.test.ts`: each platform's table, Ctrl vs Cmd, digits by `code` with shifted keys (`!`),
  no match on keyup, labels.
- `tests/unit/launch.test.ts`: fish quoting, unknown family, `CLEAR_LINE` sent.
- `tests/unit/jira.test.ts`: two pages + `isLast`; cap at 500 sets `truncated`.
- e2e `tests/e2e/app-shell.spec.ts`: switch to Ctrl+Shift keys; new case: type `cat -v` + Enter, press the view/sidebar
  shortcuts, assert the terminal text shows no `^[`/`^B`.
