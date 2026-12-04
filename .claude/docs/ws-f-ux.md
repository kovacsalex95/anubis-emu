# F. UX

**Goal:** dialogs that behave like dialogs, a Settings screen that is clear, and the everyday actions within one key or
one right-click.

**Depends on:** A (shortcut table), B (main owns settings and windows). E's terminal settings appear here.

## 1. `<Modal>`
`src/renderer/src/components/ui/Modal.tsx`: backdrop, `role="dialog"`, `aria-modal`, `aria-labelledby`; Escape closes
(through an optional `onCloseRequest` that may refuse); Tab/Shift+Tab trapped; first field (or `initialFocus`) focused;
focus restored to the opener on close. Used by NewSessionDialog, SettingsDialog, ConfirmDialog, CommandPalette.

## 2. Settings
- Sections General / Terminal / Jira (left list or segmented control). Each section has its own Save; the Jira section's
  nested form problem goes away.
- Unsaved changes: closing (Esc, backdrop, Close) asks "Discard changes?".
- Folder fields get "Browse…" (`dialog:pickFolder`, path mapped by the Host).
- `settings:set` returns `{ ok: true, settings } | { ok: false, errors: Record<field, string> }`; main checks that devRoot
  and metaRoot are existing directories (metaRoot: warn, not block, when `scripts/snapshot.py` is missing). Errors show
  under their field.
- Terminal section: font size, font family, scrollback, copy on select (E). General: notifications (needs you,
  finished), WSL distro on Windows (D).

## 3. New session
- Repository: a filter box over the repo list (type to narrow, arrows to pick) plus "Other folder…" (folder picker;
  main still requires it under devRoot).
- Name prefilled: Jira-like key in the repo's current branch name if any (`git rev-parse --abbrev-ref HEAD` through
  `repos:list` extended to return `{ path, branch }`), else the repo name; sanitized to `NAME_RE`. Editable.

## 4. Context menus
Reuse `components/ui/Menu.tsx` with a `position` prop (mouse coordinates).
- Terminal (`contextmenu` on the term host): Copy (disabled without selection), Paste, Select all, Clear, Find.
- Pane header: Rename, Colour, Split right, Split down, Resume (when resumable), Move to tab ▸, Close.

## 5. Notifications
Setting `notifications: { needsYou: boolean, finished: boolean }` (migrate the old boolean). "Finished": a window goes
`busy → idle` while the app is unfocused (or the window's tab is not shown). At most one per window per 30 s.

## 6. Resume banner
After start, when any window can be resumed (`canResume`), a banner above the tabs: "N Claude sessions were running.
Resume all · Dismiss". Resume all runs `resumeAllInTab` for every tab in tree order; failures listed in a confirm dialog.
Shown once per start.

## 7. Command palette
Mod+Shift+P opens a `<Modal>` with a filter input. Items: every shortcut action (with its label), "Focus: <window
title>" for each window, "View: Sessions/Projects/Jira", "Settings", "New tab", "Resume all". Simple subsequence match,
arrows + Enter.

## Tests
- e2e: Esc closes each dialog; focus returns; Settings shows a field error for a missing folder; palette runs "New
  tab"; right-click → Copy puts the selection on the clipboard.
- Unit: palette matcher; notification throttling (fake timers).
