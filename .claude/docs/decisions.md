# Decisions

Why anubis-emu does some things the way it does: the rules that are not obvious from the code. Code comments point
here by section name (`decisions.md "Section name"`), so rename a section only together with those comments.

## Conventions

- **Shell-world paths are POSIX on every platform.** Work folders, the META folder, window cwd, prompt and launch-file
  paths are the paths the shell sees (on Windows: inside WSL). Code that handles them uses `path.posix`, never bare
  `path`. Only the host layer (`src/main/host/`) turns them into paths the Electron process can open.
- **Comments explain why, in words.** No ticket-like codes; long reasoning goes here, and the comment names the section.
- **Security rules stay:** every IPC handler goes through `makeHandle` (sender check + zod tuple); text from META, Jira,
  providers and launch files is rendered as React text only; nothing typed into a shell contains control characters.
- **Checks before a change is done:** `pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e`, plus `pnpm test:meta`
  when the META template changes. New logic gets unit tests in `tests/unit/`; pure logic stays in `src/shared/` or a
  side-effect-free main module.

## Launching

### Launch lines are typed visibly
A launch types `claude …` into the window's shell, where the user sees it. "Press Enter for me" (on by default; a
stored value is kept) sends Enter 300 ms later; with it off, the user reads the line and presses Enter. The app never
runs a command the user cannot see. The page has no "run command" call; it sends a `LaunchSpec` and main builds the
line from validated parts.

### Nothing typed contains control characters
A newline typed into a shell is an Enter key. Every string that ends up in a typed line is refused if it contains
C0/C1 control characters or U+2028/U+2029 (`launch/quote.ts`).

### The prompt is passed by path
The line contains `"$(cat '<path>')"`, not the prompt text: the shell reads the file. The file must be a readable regular
file under 120 KiB (Linux refuses one argument over 128 KiB).

### A starter prompt becomes a file
A shell's **Claude Code** button takes an optional starter prompt as text, but the line still passes a prompt only by
path (above). So `LaunchSpec.promptText` (at most 120 KiB, never with `promptPath` or a resume; newlines and tabs
allowed, any other control character refused: it is never typed, but a file of text should stay text) is written by
**main** to `<app state dir>/prompts/<winId>-<time>.md` (mode 0600, where the shells run, through `hfs.writeAtomic`),
and the line is built with that path as for any prompt file. The page never names a path to write. The window
remembers the path, never the text (`lastLaunch`). Prompt files older than 7 days are removed when the app starts
(`cleanPrompts`, only names the app makes).

### Claude in an existing shell
A shell with no Claude Code running (status `shell`, or `exited` with the shell still there) shows **Claude Code**
and **Claude Session** in its pane header, always visible; a narrow pane shows their icons only. Claude Code types
`claude` into **this** shell (`launchHere`): in the folder it is in now (the live folder, `windows:liveFolders`), with
an automatic session name (`suggestSessionName`, numbered when taken: `uniqueSessionName`), so the window is named
like any other. Claude Session opens New session with that folder and the target **This shell**, which is offered,
and chosen, only when the dialog is opened from a pane (the session starts in the shell whose button was clicked).
Main checks the launch as every launch (under a work folder; the shell at its prompt; the window's folder) and marks
the window `kind: 'claude'`; a split from it is still a plain shell. A folder outside every work folder is refused
with main's reason and `outside`, and the modal offers "Add as a work folder and continue" (decisions.md "Workspace
items"); main forgets its one-minute folder checks when the work folders change, so the retry sees the new one.

While a program holds the shell's terminal (vim, a build), the buttons are disabled ("The shell is busy"): the status
engine sets `foreground` when the shell's terminal foreground group (`tpgid`, already in the process table) is not the
shell's own (`programInForeground`). Where the table has no `tpgid`, nothing is claimed and main's own check ("this
window is busy") still refuses.

### `default` permission mode adds no flag
Claude Code's CLI has no `--permission-mode default`; `default` means "no flag". Bypass modes cannot be chosen at all.

### Clearing the prompt line before typing
Before typing, the app sends Ctrl+E, Ctrl+U: end of line, then delete to the start. Ctrl+U alone (bash) only deletes
left of the cursor, so text right of the cursor would join the command.

## Work folders

### Everything happens under a work folder
The user names the folders that hold their git repositories (Settings → General; the first start proposes `~/dev`
when it exists). New session lists the repositories one level under each; every launch cwd, launch file and project
folder must resolve, symlinks followed, under one of them (`roots.ts`). When work folders nest, the deepest one wins.
There are no personal defaults: with none set, nothing launches.

## Sessions and status

### The app's own hook
Status comes from a small Claude Code hook the app installs into `~/.claude/settings.json` where Claude Code runs (on
Windows: inside WSL). The handler is copied into the app's data folder and gets the events folder as an argument, so
it holds no platform logic. The user sees the exact change before it is written; other hooks are kept, a backup is
made, and the app can remove its entries again. Without the hook, windows show only busy and idle (from
`claude agents`). An orchestrator's own events hook (META's `scripts/events.py`) can be replaced by the app's, on
request, so events are not logged twice.

### Needs-you rule
A window needs you when the newest hook event of its session is a `Notification` of type `permission_prompt` or
`idle_prompt` and `claude agents` does not report the session busy; or when `claude agents` itself says `waiting`.

### Resume needs a turn
Claude Code keeps no conversation for a session that never had a turn, so `--resume` of such a session fails. A window
records `talked` once its session was seen `busy` or the hook logged a `Stop` for it, and Resume is offered only then.

### A shell is killed once
Closing a window ends its shell twice over (the terminal's `pty:close`, then `windows:close`), and its entry stays
until the shell has exited. `PtyManager` marks it `closing` at the first close and then never kills, resizes or
writes to it again: on Windows a second kill, or any call on a ConPTY being torn down, corrupts the heap and the whole
app dies (seen as `0xc0000374` in `ntdll.dll`). Linux and macOS only got a second SIGHUP, so it went unnoticed there.

### Shift+Enter bytes
In a window running Claude, Shift+Enter sends ESC CR, which Claude Code reads as a newline in its prompt box (the same
bytes its `/terminal-setup` binds). In a plain shell Shift+Enter stays Enter, because bash would read ESC CR as
Meta-Return.

### Workspaces
The hierarchy is workspace → tabs → tiled shells. The registry of workspaces lives in `state.json` beside the tabs
(`workspaces`, `activeWorkspaceId`, `Tab.workspaceId`), not inside projects: one workspace may hold several projects,
and its `items` (project keys, folders, Jira keys) are references only, checked by zod (a list with a bad entry is
dropped whole). Every tab of every workspace stays mounted, as hidden tabs always were, so switching never stops a
shell; a hidden tab only drops its WebGL renderer.

The rules are main's (`normalizeWorkspaces` in `shared/state.ts`, run on every parse, and `mergeLayout`):
- there is always at least one workspace; a state with none (an older file) gets "Main" holding every tab, with the
  old `activeTabId` as its selected tab;
- each workspace keeps its own selected tab, always one of its own (else its first, or none); the top-level
  `activeTabId` is the shown workspace's, so reopening a workspace shows the tab that was selected there;
- a tab names a workspace that exists: a new tab naming an unknown one is refused (`windows:create`), a move to an
  unknown one is ignored, and a tab naming none joins the shown workspace;
- a workspace missing from a save was deleted: its tabs go with it, and their windows end like closing the tabs. The
  page asks before deleting, and a new workspace is sent to main at once, so a shell opened right after it is
  accepted;
- closing a workspace's last tab leaves it empty (it shows New shell and New session).

The page filters by workspace in one place, the `activeWorkspaceTabs` selector (store.ts): the Sessions tree, tab
cycling and New session use it. Running, the toolbar's counts, Next and Resume all stay global.

### Workspace items
A workspace holds references only: project keys, shell paths and Jira issue keys (`Workspace.items`). **Main owns
them.** The page changes them only through `workspaces:setItems`, which checks the whole list with zod (a bad entry
refuses the call, unlike the stored shape, which drops a bad list whole) and checks every folder that is new to the
list: it must exist and resolve under a work folder, like every launch folder (`checkDir` in
`shared/workspaceItems.ts`). A folder that has gone since it was added stays until it is removed, so removing
another item never fails because of it.

**Windows paths.** On Windows a typed `C:\…`, `C:/…` or `\\wsl.localhost\<distro>\…` is the same folder as its shell
path: `checkDir` maps it through the WSL host first (`looksLikeHostPath`), as a folder picked in the dialog always was.
One the distro cannot see (another distro, a network share) is refused with "not visible inside <distro>", never
dropped: the folder dialog answers `{ path } | { error }` (null only when cancelled), and the page's `pickFolder`
shows the error. Linux and macOS map nothing.

**How the dialog shows it.** Browse… fills the field and checks it there; the person presses Add (or fixes it). Each
section shows its error right under its input row, and a rejected call (a `wsl.exe` past its timeout, a refused IPC
call) is shown as "Could not check this folder: …", never lost; the Add button reads "Checking…" while main checks,
since `realpath` runs `wsl.exe` and a cold WSL takes seconds. A folder whose only problem is being outside every work
folder (`DirCheck.outside`) offers **Add as a work folder and continue**: `addRootAndRetry` (`folders.ts`) adds it to
the work folders through `settings:set`, then runs the refused action again. The rule itself stays (every launch
folder is under a work folder); the button only saves the trip to Settings. Its tooltip warns that `/mnt/<drive>`
folders are slow from WSL (9P). Layout saves cannot change items (`mergeLayout` keeps main's, and a
workspace new in a save starts with none), so a stale page can never undo a change.

Removing an item is only a reference change: it never closes a tab or ends a session. Adding a project opens its
tabs (`projectTabsPlan`): one per orchestrator, as the Sessions tree already groups them (orchestrator and workers
in one tab). The tab holding an orchestrator moves into the workspace, unless another workspace also lists the
project (then that one keeps it, and this one gets a new tab); an orchestrator with no window gets a new tab named
after it, and a project with none yet gets one tab named after its key. An empty tab of a project shows the
project's main button (`ProjectTabCard`), so Start and Continue work from where the session will open: New
session's prefill looks for the project's tab **in the shown workspace** only (C's open point, settled this way),
which is the tab the workspace just made.

### Workspaces follow new orchestrators
A workspace that lists a project keeps following it: when the project's orchestrator list grows (its source reports
one more, or a window named `<KEY> · orch[ <label>]` appears), every workspace listing it gets the new orchestrator's
tab, the same tab `projectTabsPlan` would have made (`followTabsPlan`), showing `ProjectTabCard` until its window
exists. Tabs are only made, never moved or closed; removing the project from a workspace stops it.

**What is remembered is the tabs.** A tab carries `orchestrator`, the session name it was made for (main keeps it only
when it names an orchestrator of the tab's own `projectKey`, `checkTabOrchestrator`). "Never twice" asks the tabs: a
tab of the workspace holding that orchestrator's window, or made for it, means nothing to do, even after it was
renamed. An older state.json gets the field from the title (`migrateTabOrchestrator`: a project tab whose title is
one of its own orchestrators), since that is how such tabs were named. A tab made for a project that had no
orchestrator yet (named after its key, still empty) is taken over by the first one rather than doubled.

**When the list "grows".** The page compares each project's orchestrators with what it has seen this run
(`orchestratorsGained`). The first list seen for a project, after its source has answered once, is the starting
point, so a restart or the first snapshot never makes tabs: one closed by hand stays closed, and nothing is doubled.
An orchestrator that leaves the list (its window closed) and comes back is not new. The cost: one gained while the
app was closed is not followed; adding the project to the workspace again makes its tabs.

**Where its window opens** (`orchestratorTarget`, `orchestratorTab` in the page): an orchestrator's window from Start,
Continue, New orchestrator…, a launch file, a ready job, or the planner's launch goes to that orchestrator's tab in the
shown workspace when that lists the project, else in the first workspace (bar order) that does, made there when
missing; with none, where it went before (the key's first tab). New session shows this as "The orchestrator's tab",
chosen by default for an orchestrator's name. Workers keep their place under their orchestrator (`parentWinId`, the
launch file's `orchestrator`). Resume, from the project's button, menu or tab card, moves an ended orchestrator's
window into its tab only when it sits in a workspace that does not list the project and has no workers under it:
moving it away from its workers would break their tree.

Folders are the workspace's default folders: New session lists them first, and a new shell's folder picker lists
them after the source shell's folder (first, so preselected, when no window of the shown workspace is focused). Jira issues show in the Jira view's "Workspace" section through `jira.issue` (one call per
key, cached by main for 5 minutes), so they show whether or not they are in the sprint.

**Search.** `jira.search` is a new call on the same enhanced search endpoint (`POST /rest/api/3/search/jql`), which
the scoped token's `read:jira-work` covers. A key or a link is fetched by key instead (a JQL `key = …` fails for a
project that does not exist). Other text is never pasted into JQL raw (`jqlText`): control characters and the
characters Jira's text search reads as operators become spaces (they would need a double escape and mean nothing to
a word search), what is left is cut at 200 characters, and `"` is escaped, so the string literal always ends where
it should. Two searches put the user's own issues first (`assignee = currentUser()`, then the rest), newest first,
20 in all; JQL has no "order by is mine".

**Automatic name.** While `titleAuto` is on, a workspace is named after its items: the first project's title (else
its key), else the first Jira key, else the first folder's name, else `Workspace N`. The three lists are stored
apart, so "first" means projects, then Jira issues, then folders, rather than the order they were added in.

**The fake Jira.** e2e tests start the unpackaged app with `ANUBIS_FAKE_JIRA=<fixture.json>` (`jira/fake.ts`): Jira
calls are answered from the fixture and the token "store" does not encrypt, so no test touches a real site or the
user's keyring. A packaged build ignores the variable, as it ignores `ANUBIS_USER_DATA`.

### Workspace shortcuts
Linux and Windows: Ctrl+Shift+PageDown / PageUp for the next / previous workspace (Ctrl+PageDown / PageUp already step
through tabs, so Shift is the natural "one level up"), and Ctrl+Shift+F1…F9 for workspace 1…9. Ctrl+Shift+digits were
not free (views, zoom reset). Alt is never used: readline binds Alt+digit (digit-argument) and GNOME Terminal and
Konsole use it for tabs, and on Windows (and some Linux layouts) AltGr is Ctrl+Alt, which types characters (on a
German layout AltGr+Q is `@`). Ctrl+Alt+F-keys switch virtual consoles and KDE uses Ctrl+F1…F4 for desktops, but
neither GNOME, KDE nor Windows binds Ctrl+Shift+F-keys or Ctrl+Shift+PageUp/PageDown by default. In a shell those keys
only send escape sequences nothing binds, and the app swallows them like every app shortcut.

macOS: ⌥⌘] / ⌥⌘[ and ⌥⌘1…9, matched by key code (Option changes the character). ⌘1…3 stay the views and ⇧⌘]/[ the tabs;
⌃1…9 is left alone because Mission Control uses it for Spaces.

### The Workspace view
A left-bar view (`workspace`, the fourth; Ctrl+Shift+4, ⌘4) that gives an overview of the **shown** workspace, laid
out in sections so more (statistics) can go under the first one later. Today it has one: **Folders**, the workspace's
own `items.dirs` in their stored order. The global work folders stay in Settings → General; the two are different
things, and only the workspace's are listed here.

**Nothing new about folders.** Add is the items dialog's field, extracted as `FolderField.tsx` and used by both, so
the checks (`checkDir` in main, a typed Windows path mapped), the messages and "Add as a work folder and continue"
are the same code. Every change goes through `workspaces:setItems`, so the view and the dialog can never disagree: the
view reads the store, which main's answer updates. Remove is the same reference change as everywhere else (no tab
closes, no shell ends). It always asks first, from the menu and from the Delete key. Enter on a row does nothing:
opening a shell stays an explicit menu choice.

**Missing folders.** A folder that has gone since it was added stays in the list ("Workspace items"), so the view marks
it "missing" and still offers Remove (Open a shell here is disabled: the shell would start in the home folder
instead). Main answers `workspaces:missingDirs(workspaceId)`, which only looks at that workspace's own folders, so the
page cannot use it to probe arbitrary paths. It is a plain `stat` through the host's path mapping, not `realpath`, so
on Windows it costs no `wsl.exe` per folder. The page asks when the list changes and when the app window gets the
focus back (a folder deleted meanwhile in a file manager or a shell); there is no polling.

**Open a shell here** makes a new tab in the shown workspace with a shell in that folder: `addTab` + `addWindow`, the
same calls the folder picker ends in, without the picker, since the folder is already chosen. Main still checks the
folder like any window's.

**The keyboard.** The list is one tab stop with a roving cursor, like the Sessions tree: ↑/↓, Home and End move
(`listStep` in `shared/listNav.ts`), the focused row is the one the keys act on however it got the focus, and the
context-menu key or Shift+F10 (`isMenuKey`) opens the row's menu under it.

### + Shell is a row of its tab
The Sessions header has one button, **Tab**. A new shell is made from the tab it goes into: every tab's last row is
**+ Shell** (`tab-new-shell`, with `data-tab-id`), drawn as quiet text with no background, left-aligned like the shell
rows (its icon where a shell row's status dot starts). On hover the whole row lights up, as large as a selected shell
row, with a pointer: the row is the button. The row is the tree item; the text inside it is only its look (a real
`<button>` inside a `treeitem` would be a second focus stop). It shows in an empty tab too, so every tab can now be collapsed
(the chevron is always there), and hides with the tab's other rows. A click shows that tab, then runs the same
`newShellPane(tab, 'right')` as Split right: the picker pane opens right of the tab's focused window, else its active
pane, and lists that pane's live folder first. The tab's menu "New shell here", the split shortcuts and the pane
header's buttons are unchanged.

**It is a tree item the arrow keys land on**, not a button reachable with Tab. The tree has one tab stop and a
roving cursor; a button per tab would add a tab stop for every tab, and reaching it would mean leaving the arrow-key
model halfway down the tree. As an item it sits in `items` like any row (`kind: 'add'`): ↑/↓, Home/End and ← (to its
tab) work as for a window row, Enter or Space opens the shell, F2 and Delete do nothing, and it is neither dragged nor
a drop target. It counts in its level's `aria-setsize`, since it is one of that level's items.

### Parent links are validated by main
A window's `parentWinId` is kept only when the parent exists, is in the same tab, is not itself, and following parents
never loops. Main enforces it (`stateMerge.ts`), the page draws the same rule (`sessionsTree.ts`), so the page can never
save a tree main would have to guess about.

### New shells start with a folder picker
Tab, a tab's + Shell, Split right / down (pane header, menu, shortcut), "New shell here", Split as worker, and an empty tab's
or workspace's New shell open a **folder picker pane** where the shell will be (`FolderPickerPanel.tsx`). It lists
the source shell's live folder (preselected, so Enter keeps "new shells open in the live folder"), the workspace's
folders (`×` removes one from the workspace), then home, each once (`pickerOptions` in `shared/folderPicker.ts`).
"+ Add folder…" checks a folder as the workspace dialog does (with its "Add as a work folder and continue"), adds it
to the workspace and opens the shell there. Escape or the pane's `×` closes it with nothing started; a tab New tab
made for it goes too while still empty. Launches (New session, launch files, ready jobs, the planner, Resume) know
their folder and never show it.

**A picker pane is not a window.** Main never sees it, so there is no window without a shell and no state change:
the page keeps `pendingPanes` (`ui.ts`). Every pane is one dockview component (`PaneBody` in `TabView.tsx`) that
shows the picker until a window with the pane's id exists, then the terminal. dockview cannot change a panel's
component, and a remove and re-add would move splits around; with one component nothing in dockview changes, as a
spike confirmed (same place, same layout tree). The pick creates the window **with the pane's id**, and the pending
entry goes only after it exists, so the panel is never without one. While a tab has a picker its layout is not
saved (main would keep a pane with no window, and a restart would show it empty); it is saved once the picker is
resolved. Pressing Enter before the source's live folder has been read waits for it, so the choice is where the shell
is now.

### New shells open in the live folder
The picker's preselected choice: the source shell's current folder, read at that moment through the Host
(`Host.liveCwd`): `readlink /proc/<pid>/cwd` on Linux and inside WSL, `lsof -a -p <pid> -d cwd -Fn` on macOS (no
`/proc`; about 50–100 ms). OSC 7 would need a line in the user's shell config, so it
is not used. It is the shell's own folder even while a program runs in the foreground: a new shell beside Claude
belongs where Claude was started. Main keeps the folder only when it exists and is under a work folder or the home
folder (symlinks followed, as for launches); otherwise the window's stored folder is used. Main also stores it as the
window's `cwd` (it owns that field), so a restart reopens the shell where it was. New tab now opens with a shell,
since a tab "from here" is useless without one.

**Shown vs. stored.** The pane header shows the folder the shell is in now, whatever it is (`cd /`, `/mnt/c/…`
outside every work folder), while main stores, and opens new shells in, only the accepted one above. The shown folder
is page-only (`liveFolders.ts`, never saved); main stays the owner of `cwd`. One call, `windows:liveFolders`, returns
both for a list of windows (`liveFolders` in `main/liveCwd.ts`), and main remembers each folder's check for a minute,
so a shell that stays put costs no `realpath` (a `wsl.exe` on Windows) per tick.

**Polled, batched.** Every 2 s while the app is visible, the page reads the folders of every window of the shown tab
(renamed ones too), and at once when a pane gets focus or a tab is shown (`panePoll.ts`); hidden tabs are not read
and catch up when shown. Each tick is one batch (`Host.liveCwds`): on Linux one `readlink` per pid in `/proc`, no
process; inside WSL **one** `wsl.exe` running a fixed loop over the pids from the status snapshot (`PID_CWDS_SCRIPT`,
the pids as its arguments; a gone pid prints an empty line rather than shifting the others, which a bare
`readlink a b c` would); on macOS **one** `lsof -a -p a,b,… -d cwd -Fn`, about 50–100 ms a tick, so 2 s is
acceptable (if it is not, poll macOS every 5 s). `lsof` fails when one pid has gone; then each pid is read alone.
The automatic names read the same results: no folder call of their own.

### Automatic names
A tab or window carries `titleAuto`. While it is set, the app renames it: a shell after its folder and branch, a
Claude window after its session (else its project key), a tab after its windows' shared project key, else their
shared folder, else the first window (`src/shared/autoName.ts`, pure). A rename by the user clears it; the
"Automatic name" checkbox sets it again and renames at once, or clears it and keeps the name. A flag rather than
guessing from the text, so a user's name that happens to look like a folder is never overwritten. Older state files
get the flag from the title: only `Tab N`, `shell N` and `Main` (what the app used to make) count as automatic. The
first start's tab is automatic; a new tab made with a name (a project key, a provider) starts with the flag off, so
that name stays.

Names change only on events (a shell opens; a new shell or tab is made from a window; a pane gets focus; the pane
folders' poll sees a shell's folder change) and a re-check of the visible tab's automatic shells every third poll
(6 s; the branch may change without a `cd`), never on a fast timer, never while that title's rename field
or its name-and-colour editor (double-click, `ItemEditPopover`) is open, and never touching colours: names that move while you read them are the risk. The folder is the poll's accepted one; the branch comes from
`git -C <dir> branch --show-current` (`windows:branch`, at the window's stored folder) run where the shells run (no shell, 3 s timeout), a short hash for a detached
HEAD. Two modes only, automatic or the user's: a launch names its Claude window after the session only while the
title is automatic, and keeps a name the user chose (`titleAfterLaunch`).

## Projects and providers

### One kind of project
The page has one `Project` type (`src/shared/projectModel.ts`): key, title, status, epic, repositories, docs,
orchestrators, other sessions, and the needs-you, rank and next-step fields where the source has them. Two pure
adapters make it, one from a provider's or META's snapshot and one from the built-in list; the Projects view, its
actions and the toolbar's Next read nothing else, so a built-in project and a provider's look the same. `source`
decides only how an action runs (the New session dialog, `/start` typed into META, or the provider's action) and
which actions exist (`SourceCan`): what a source cannot do is hidden, never greyed. Two differences stay on purpose:

- **The main button.** Focus when the first orchestrator's window is live. Otherwise a built-in project, which has
  no planner to ask, continues its newest live or resumable window and else starts; a snapshot project continues its
  first orchestrator's window (resuming it when it has ended and can be resumed, else showing it), and with no such
  window asks its source, by status.
- **Next.** A snapshot ranks by its own needs-you and priority; the built-in list by live windows, then the sprint.
- **Park.** A snapshot project (META, a provider) offers Park only when it is reassigned, where it is the main action:
  parking is the planner's call, and a button on every row invited parking by mistake. A built-in project, which has
  no planner, offers Park whenever it is open.

The collapsed-group setting keeps the built-in list's own ids (`builtin:<group>`), so a choice stored before stays.

### Several orchestrators
A project may run several orchestrators: `<KEY> · orch` is the first (the main one), others are
`<KEY> · orch <label>`, the label `[a-z0-9-]{1,20}` so it is one shell word and passes every name and type check
unchanged (`NAME_RE`, the META command whitelist, a planner's patterns). `parseRole` reads it as `orch` with the label
as its `id`, so they sort by label with the unlabelled one first. A worker goes under the orchestrator that launched
it (`parentWinId`); without one, under the key's first open orchestrator in its tab, by label, never by a manual drag.
A ready job's ghost goes under the orchestrator named in its launch file's optional `orchestrator` field (the
orchestrator that wrote it; META's `write-launch --orchestrator`), else, or when that one is not open, under the
first one. The field must name an orchestrator of the file's own key, or the file is refused like any bad field.

A snapshot sends `orchestratorSessions` (META: `orchestrator_sessions`), the main one first. The single
`orchestratorSession` is still read, as a one-item list, and META's snapshot and provider still send the first name
in it, so older Anubis builds and older providers keep working both ways. The change is additive, so the provider
protocol stays 1. The page also adds the `<KEY> · orch <label>` windows it sees, so an orchestrator started by hand
is listed before its source knows it.

"New orchestrator…" asks for a label and starts it like Start does: META's folder types `/start <KEY> <label>`
(whitelisted), a provider gets `start` with `args.label` and answers the line to type, and the built-in list opens
New session as `<KEY> · orch <label>`. META's template keeps the list in `project.toml`; an older file's single
field is read as the list and stored as one at the next write, so its upgrade (version 3) has no data step.

A project does not need an orchestrator: the same menu's "New session (no orchestrator)…" opens New session
prefilled with the project's first repository and `<KEY> · main` (numbered when taken), for every source. It goes
straight to the dialog, never through a provider, since nothing needs planning; `<KEY> · main` has no orchestrator
role, so the session sits at its tab's level.

### Projects without a provider
With no provider active, the Projects view keeps its own list (`projects.json`): a key, repositories and an optional
docs folder per project. Ready jobs are looked for in each active project's docs folder, with the same launch-file
rules as a provider's.

### Providers are trusted by hash
A provider is a folder with `anubis-provider.json`. Before trusting it the user sees its exact commands and the line
patterns it may type. Trust stores the SHA-256 of the manifest and every command file; they are checked before every
run, and any change pauses the provider until the user trusts it again. Trusting is refused if anything changed since
the preview the user saw.

### Provider commands run without a shell
A provider's commands run with `execFile` (no shell), a sanitised environment, a timeout and a cap on output, in the
provider folder, where the shells run (inside WSL on Windows). Output over the cap counts as a failure, not as a
truncated answer.

### The planner only gets lines it declared
Lines a provider asks to type go only to its planner session (a Claude session with the provider's declared name, in
its folder, opened on demand), only when they match the patterns in its manifest, only while that session is idle,
and one at a time: the next waits until the session has taken the previous one.

## META

### The app writes META's repo only when the user asks
Day to day it runs `snapshot.py --json` (or the provider's commands), reads launch files and the events log, and types
whitelisted commands (`/start <KEY>`, `/close <KEY> done|parked|archived`) into the running META session. It writes a
META folder only for Install META… (a new or empty folder) and Upgrade… (only the code paths of `MANIFEST.code`, after
the user has seen the list); a provider's own actions change its files through its own scripts.

### Project keys
A key is a Jira key (`PROJ-123`, `XY-9A7B`) or `NOJIRA-<slug>`. Keys are the only user-ish text allowed in a META
command line, so the key pattern is strict.

### Queued `/start`
"Start via META" with no META session running types META's launch line (the user presses Enter), then waits up to ten
minutes for META to become idle and types `/start <KEY>` into it, again without Enter.

### Worker launch files
Orchestrators write `*.launch.json` files under their project's `docs` folder. Such a file is accepted only when its key
is the project's, its name starts with `<KEY> · `, its `orchestrator` (optional) is `<KEY> · orch[ <label>]`, its real prompt path is under the project's real `docs` path, and the
spec passes the normal launch validation (cwd under a work folder, prompt readable). `note` is one line; `after` names a job
this one waits for (shown dimmed, "Launch anyway"). A bad file becomes a job that can only be dismissed.

### Reassigned projects
`reassigned === true` means the first Jira key's assignee is someone else. `null` means nobody checked, so it is not
treated as reassigned.

### Collapsed groups
Some Projects groups (Parked) start collapsed. `settings.ui.collapsedGroups` stores the groups the user flipped from
their default, so changing a default later does not invert everyone's choice.

## Jira

### Read-only, scoped token by default
Jira is only read. A scoped token (`read:jira-work`, `read:jira-user`) through Atlassian's API gateway is the default;
the site's cloud id comes from its public `/_edge/tenant_info`, with no credentials sent. A classic token keeps
working. The token is stored only as OS secret-store ciphertext, decrypted per request, and never returned, logged or
put in an error or URL. On Linux, a secret store that would keep it as plain text is refused. A 200 answer without an
account id (the anonymous user) counts as a failed test.

## The app window

### The window's size is remembered, not its place
The app window opens at the size it was last left at (`windowSize` in `state.json`), else 1400 × 900. **Main owns
it:** it is not in `PublicState` and no page call sets it, so the page can never write it. Its schema is additive
and optional, so an older file loads unchanged (no migration step), and a bad value is dropped alone.

- **Saved** half a second after the last `resize` event (a drag fires dozens), and at once when the window closes;
  a write that happens while quitting goes to the file straight away, since `stop()` has already written it.
- **Normal size only.** While the window is maximized, full screen or minimized nothing is saved, so the stored size
  stays the last normal one and un-maximizing after a restart gives a sensible window (`sizeToSave`).
- **Clamped** on open to the work area of the display under the pointer (where window managers usually open a new
  window), so a size saved on a larger monitor still fits, and kept at least 640 × 420 (the Sessions tree beside a
  pane) unless the work area itself is smaller (`initialSize`).
- **Never the position.** The window manager places the window: a stored position is wrong after a monitor change,
  and Wayland does not let an app place its own window anyway.
- **Maximized is not restored.** A window closed maximized reopens at its normal size. Restoring it would need a
  second stored field and a `maximize()` call after the window opens, more than a one-line change, and only the
  size was asked for.

### The window's own title bar
The workspace bar is the window's title bar: the menu (☰), the workspace tabs and `+`, an empty part, then the
window buttons. Each platform keeps what its users expect (`shared/windowChrome.ts`, one pure `chromeMode`):

- **Linux: no frame** (`frame: false`), and the bar draws minimize, maximize/restore and close. A spike on KDE
  Plasma 6 (Wayland, and X11 through XWayland) found nothing missing: the frameless window resizes from every edge and
  corner, keeps KWin's shadow and rounded corners (Chromium draws its own), snaps when dragged to a screen edge, and
  a double-click on the drag region maximizes.
- **macOS: `hiddenInset`.** The native traffic lights stay (custom ones would lose full screen and tiling), placed in
  the bar's left end, which keeps 76 px free for them.
- **Windows: `titleBarStyle: 'hidden'` with `titleBarOverlay`**, the native caption buttons drawn over the bar's
  right end in the bar's colours (`OVERLAY_COLORS`, tokens.css), which keeps Windows 11's Snap Layouts. The bar keeps
  their width free with the Window Controls Overlay CSS variables (`env(titlebar-area-*)`).

**Drag region.** The bar is `-webkit-app-region: drag`; every button, tab and input in it is `no-drag`, so tabs
still click, take the keyboard and drag-reorder (HTML drag and drop works inside no-drag elements). Only the tab
strip scrolls; the menu and the window buttons never shrink, and the window's minimum size (`MIN_SIZE`, 640 × 420)
leaves room for all of them.

**Double-click maximizes natively** on all three platforms: the drag region is the window's caption, so the window
manager (Linux, seen in the spike: the page gets no mouse event there), Windows (caption hit-test) and macOS (Electron
honours the system's double-click setting) handle it. The page therefore has no double-click handler; one would never
fire. The maximize button's icon follows the window, whoever maximized it: main pushes `window:maximized`.

**Calls.** `window:chrome` (the mode the window was made with, and whether it is maximized), `window:minimize`,
`window:toggleMaximize`, `window:close` and `app:quit`, each through `makeHandle` with an empty zod tuple, so a call
with arguments is refused.

**"Use the system window frame"** (`settings.ui.systemFrame`, off by default) is a compatibility option for a
desktop where the frameless window misbehaves. It is read once, when the window is made (a frame cannot change on a
live window), so it takes effect after a restart, which Settings says. With it on, the window is framed as before,
the bar keeps only the menu and is no drag region, and the system's close button behaves like the bar's (below).
The field is new and optional with a default (`.catch(false).default(false)`), so an older `state.json` loads with
nothing lost and needs no migration step; the page always sends it with the rest of `settings.ui`.

**Settings moved to the menu.** The left bar holds views only; Settings is the menu's first item, the palette's
"Settings", and **Ctrl+,** (⌘, on macOS), the common shortcut for it. Unlike the other app shortcuts it is plain
Ctrl: Ctrl+, produces no control character, so no shell or Claude Code binding is lost.

### Close hides, Quit quits
Closing the window and quitting the app are separate. **Close** (the bar's ×, the system's close button, the red
traffic light) never quits and never asks: the shells, sessions, status and notifications keep running in main.
**Quit application** (the menu, the tray icon's menu, the palette, ⌘Q) is the real quit. It goes through
`before-quit` and `QuitGuard`, which asks first while a session is busy or needs you; only after that may the window
close. The question moved there from the window's `close` event.

**Where close puts the window** (`closeAction`):
- with a tray, it **hides** the window; the tray icon (a click, or its menu's Show) brings it back;
- with **no tray**, it **minimizes**, so the window is never hidden with no way back (the taskbar or dock has it);
- on **macOS** it always hides (the platform's convention); the menu-bar icon and the Dock icon (`activate`) bring it
  back. A full-screen window leaves full screen first, or hiding it would leave a black Space.
- **A second start** of the app (the launcher, the desktop entry) shows and focuses the window, hidden or minimized:
  the single-instance lock's `second-instance` event. It is the way back on every desktop.

**Is there a tray?** Electron cannot tell whether its tray icon is visible. macOS (the menu bar) and Windows (the
notification area) always have one. On Linux, Electron's tray icon is a StatusNotifierItem, which shows only where a
StatusNotifierItem host runs: KDE has one, and GNOME only with the AppIndicator extension. So main asks the session
bus whether `org.kde.StatusNotifierWatcher` has an owner (`NameHasOwner`), through `gdbus`, else `dbus-send`, with
no shell and a 2 s timeout (`main/app/tray.ts`). Any failure (no bus, neither program, a timeout) counts as no tray.
Until the answer comes (milliseconds), close minimizes. The tray icon is made only when there is a tray.

**The tray icon** is drawn for the tray (see "The app icon"): `trayTemplate.png` on macOS, `tray.ico` on Windows,
`tray-32.png` or `tray-64.png` (on a scaled display) on Linux, from `resources/tray/` packaged or `build/tray/`
unpackaged, used as drawn. A distribution that brings its own PNG has no tray files: its PNG is the tray icon, as
before (`resources/icon.png`, or the staged `out/distribution/icon.png` unpackaged), scaled down once (64 px on
Linux, 32 on Windows, 18 on macOS). Its menu: Show, a separator, Quit application. The template
and the handlers are built by plain functions (`trayMenuTemplate`, `setUpTray`), so the unit tests drive them with a
fake `Tray`; a real tray icon cannot be clicked by Playwright.

**Windows shutdown or sign-out.** A window's `session-end` quits at once with no question (`QuitGuard.endSession`):
a close that only hid the window would hold up the shutdown.

**Linux (and macOS) logout or shutdown.** Electron has no session-end event on Linux. A KDE or GNOME logout, or a
shutdown, first sends the window a close (which only hides it) and then SIGTERM to the process, with SIGHUP when its
terminal goes away. Left to Chromium, either signal becomes a plain `app.quit()`, and the guard could put the busy
question on screen while the desktop is logging out, until the session manager kills the app without saving. So
SIGTERM and SIGHUP take the same path as Windows' `session-end` (`main/app/signals.ts`): `QuitGuard.endSession` quits
with no question, and `before-quit` still saves state.json and ends the shells. macOS logs out through an Apple event
(which reaches `before-quit` and may ask, as ⌘Q does), but a SIGTERM there means the same as on Linux, so it is
handled the same. Windows gets no listener: it has no SIGTERM, and Node fakes SIGHUP only for a closing console.
- **The handlers are added in `whenReady`**, not when the main script loads. Chromium installs its own SIGTERM, SIGINT
  and SIGHUP handlers after the script has run, and the last handler installed wins; one added at load is silently
  replaced (the e2e test caught this).
- **SIGINT is not handled**: Ctrl+C in a terminal (on `pnpm dev`) is a person at a keyboard, and Chromium's quit stays.
  electron-vite also forwards the Ctrl+C to Electron, so it gets SIGINT twice, and Chromium exits at once on the
  second (the log shows no `app quit`); this change leaves that as it was. electron-vite's own restart after a change
  to main sends SIGTERM, which now quits cleanly without the question.
- **Playwright's teardown** (`app.close()`) calls `app.quit()`, not a signal, so it is unchanged.

**No `backgroundThrottling: false`.** A hidden window's page is throttled like a minimized one always was, and that
is kept. Everything that must happen while nobody looks runs in main: the shells and their output (buffered until
the page reads it), the status engine, notifications, launch files, a queued `/start`, the planner. The page's own
timers are only refreshes and polls (META and Jira every so often, the pane folders "while visible"), which catch up
when the window is shown. Turning throttling off would spend CPU on drawing terminals nobody sees.

**Tests.** `ANUBIS_TRAY=none` or `yes` decides instead of D-Bus, honoured only by an unpackaged build (as
`ANUBIS_USER_DATA` is), so e2e can test both close behaviours on any desktop.

## Notes

### Notes
A workspace's notes are plain Markdown files in the app's data folder, `<userData>/notes/<workspace id>/<name>.md`
(`main/notes/store.ts`). **The folder is the source of truth:** state.json keeps no list, so a note can be opened,
backed up or deleted outside the app, and the list is whatever the folder holds. They live on the app's side of the
machine on every platform: they are not shell paths, so no Host or WSL code touches them, except the folder Export's
dialog starts in.

- **Names.** One path segment from a safe set (letters, digits, space, `.`, `-`, `_`, starting with a letter or
  digit, not ending with a space or a dot, no `..`), at most 80 characters, `.md` added (`shared/notes.ts`). Main
  checks every name and workspace id again before it builds a path, whatever the page sent, and lists only files
  whose names pass, so nothing the page sends can reach outside a workspace's folder. Clashes ignore case, as macOS and
  Windows file systems do; a copy or move into a workspace that has the name gets `-2`, `-3` and so on (`freeName`).
  A rename that clashes is refused with the reason instead.
- **Names the system refuses: the OS is the judge.** Windows will not make a file named after one of its devices
  (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`, with any extension). Linux and macOS take those names,
  and a note never leaves the machine it was made on, so the name rule keeps no list of them: it would refuse valid
  names on two platforms, and could still miss what a given Windows version or file system refuses. Instead, when a
  create, rename, copy or move fails, main answers with a plain reason: "This name can't be used on this system
  (EINVAL)" for the codes a refused name gives (`EINVAL`, `EPERM`, `ENOENT`, `ENAMETOOLONG`, `EILSEQ`; libuv's
  names for Windows' invalid-name, access-denied and invalid-parameter errors), "already exists" for `EEXIST`, and
  "the system refused (CODE)" otherwise (`refusedMessage`). The code stays for support; the path does not. A note
  that vanished meanwhile says it is gone.
- **A refused call leaves nothing half-done** (`NotesStore.attempt`): a file it made is removed (a copy that died
  half-way, never a file that was already there: `wx` and `COPYFILE_EXCL` fail with `EEXIST` before making
  anything), a workspace folder it made is removed while empty, and a rename either happens or not. The open note
  and the lists change only on success, as before.
- **Writes** are atomic (temp file, fsync, rename: `atomicWrite`) and refused over 5 MB. Only an existing note is
  written, so an autosave that arrives after a delete or a move never brings the file back. The page saves 500 ms
  after the last change, on blur, when another note or a tab is shown, before a rename, move, delete or export, and
  when the window closes.
- **Delete** uses `shell.trashItem`, so it can be undone from the OS trash. A deleted workspace's folder goes to the
  trash too: main does it when a layout save no longer has the workspace (the page asks first and says how many notes
  there are), so the page cannot forget it.
- **Export** writes a copy where the save dialog points (it starts in the workspace's first folder, mapped with
  `toHostPath`, so on Windows a `\\wsl.localhost\…` folder; else home). The app never reads, edits or tracks that
  copy, and the note stays: a note bound to an outside file would need a watcher and a conflict rule for edits made
  elsewhere, for little gain.
- **Tests** stub the trash and the dialog with `ANUBIS_FAKE_TRASH=<dir>` and `ANUBIS_FAKE_SAVE_PATH=<file>`, honoured
  only by an unpackaged build, as `ANUBIS_FAKE_JIRA` is.

**The open note.** `Workspace.openNote` (a file name or null) is the note the workspace shows in place of its tab when
the content area shows notes.
It is main's, like `items`: a layout save never changes it (`mergeLayout` keeps main's), and it changes only through
the note calls (`notes:setOpen`, create, rename, move, delete), which answer with every workspace's open note for the
page to mirror. Main keeps it pointing at a note that exists: a rename follows it, a move or a delete clears it, a
note missing at start or in a list clears it (`renameOpenNote`, `closeOpenNote`, `pruneOpenNotes` in stateMerge.ts).
An older state.json gets null everywhere (`migrateOpenNote`, a pure function run before the schema), so it opens on
its tabs as before.

**In place of the tab, not beside the shells.** A note replaces the content area rather than becoming a dockview
panel: no window kind without a shell, nothing in status, resume or kill has to learn about one, and the tiling stays
terminals only. Every `TabView` stays mounted while a note is shown, so the shells keep running and their terminals
are not recreated.

**The activity bar switches the content area.** What it shows is the page's own choice (`content`, `tab` or `note`,
not saved): **Sessions** shows the tab, **Notes** the open note, or a hint with New note when there is none. Projects,
Jira and Workspace leave it as it is. Anything that shows a tab shows it here too: selecting a tab (the Sessions view,
tab cycling, the palette, a notification, Focus), a new tab, or a new shell in the shown tab. None of them closes the
note, so Notes brings back the one that was open; only the note's × closes it. A restart shows the note again when the
app was left in the Notes view. Before, a note stayed on screen whatever view was picked, and the only way back to the
shells was to select a tab.

**Editor, Split or Preview** is a page preference per note, kept in the page's own storage (`localStorage`): losing it
costs nothing, and main's state stays free of view details. A new note opens in the editor.

### Notes: Monaco under the CSP
The editor is `monaco-editor` from npm, never a CDN: `@monaco-editor/react`'s default loader fetches Monaco from a
CDN, which `connect-src 'none'` and `script-src 'self'` forbid, and which would break offline use. The CSP is
unchanged: no `blob:`, no `unsafe-eval`, no remote source.

- **Only what a note needs** (`components/notes/monaco.ts`): the editor API, core commands, find, clipboard, comment,
  folding, multi-cursor, line and word operations, links, and the Markdown language. No other language, no hover, no
  suggestions, and no command palette or quick open (those contributions are not bundled; F1 and Ctrl+Shift+P are
  also unbound in Monaco's keybindings). The chunk is loaded on demand, when a note is first shown.
- **Workers are bundled files.** `self.MonacoEnvironment.getWorker` returns a Vite `?worker` import, a file served
  from `'self'`; Monaco's default would make the worker from a `blob:` URL. Monaco makes its worker service only when
  something asks for it, so the editor asks once (`startWorkerService`), or the link finder would never run. The e2e
  test checks the worker starts and that no `Refused to` message is ever logged.
- **The codicon font** is a bundled asset (`font-src 'self'`). Monaco's package exports map every subpath to a `.js`
  file, so its CSS is reached through a Vite alias, `monaco-css/…`.
- **App shortcuts win.** The page's capture-phase `keydown` listener on `window` runs them first; the editor's
  container stops those same keys in the capture phase, so they never reach Monaco (Ctrl+Shift+B, Ctrl+Shift+P and
  the rest do what they do everywhere). Keys with no page action (copy, paste, find) and plain Ctrl keys stay Monaco's.
- **Theme and font:** a dark theme built from the app's tokens (read from `tokens.css` at start), and the font family
  and size of Settings → Terminal.
- **DOMPurify**, which Monaco brings for its hover markdown, is pinned to a release without known advisories through
  `overrides` in `pnpm-workspace.yaml`; drop the override once Monaco depends on a fixed version.

### Notes: the preview
`react-markdown` with `remark-gfm` (tables, task lists, strikethrough). It builds React elements, never HTML, so the
"no HTML from outside" rule and its lint (`react/no-danger`, `no-unsanitized`) stay on with no exception. There is no
`rehype-raw`, and raw HTML written in a note is turned into text before rendering (`remarkHtmlAsText`): a `<script>`
shows as the text it is. Links open only through `shell:openExternal`, which takes http and https alone. Images: the
CSP blocks remote ones (`img-src 'self' data:`), so the preview shows their alt text as a small placeholder; local
images are out of scope. Split keeps both sides at the same fraction of their scroll height (proportional, not line
by line: simple, and good enough for prose).

## Packaging and security

### The app icon
The logo (`icon.svg`, a jackal head with the app's `>`) has three derived sources beside it, and `pnpm icons`
(`scripts/icons.ts`) draws every file the builds need from them into `build/`. The output is committed, so a build
needs no drawing step and no tool beyond Node.
- **`icon-tile.svg`**: the logo on a dark (`#171a21`) rounded square, on Apple's grid (an 824 px square in a 1024 px
  canvas). macOS (`icon.icns`, 16 to 1024 px at 1× and 2×) and `build/icon.png` take the whole canvas. Linux
  (`build/icons/NxN.png`) and Windows (`icon.ico`) take a tighter crop of the same file (the square fills 92 %), as
  icons there fill their slot; Apple's margin would make the app look smaller than its neighbours.
- **`icon-small.svg`**, for 32 px and below on Linux and Windows: no brow facet, a thicker `>`, lighter brown, and
  the head filling a full-size square. The tile's detail turns to mush at 16 px.
- **`tray.svg`**: the head as one solid shape with the `>` cut out of the throat. On macOS it is black on
  transparent, a **template image** (`setTemplateImage`, never resized, `@2x` beside it), which the menu bar turns
  white or black with the theme.
- **Linux and Windows trays cannot follow the theme**: an app does not learn the panel's colour, and a dark Plasma
  panel, a light GNOME top bar and Windows' light or dark taskbar all occur. So their tray icon is the same glyph in
  **one gold (`#f0b04a`) with a dark (`#171a21`) rim**: on a dark panel the gold carries it and the rim disappears;
  on a light one the rim draws the outline the gold alone would lack (gold on white has too little contrast). A black
  or white glyph would vanish on one of the two; the full-colour tile would be a dark blob on a dark panel.
- **Small ICO sizes are 32-bit BMPs, 256 px is a PNG**: what Windows' own tools write, and what every consumer
  (resource compilers, NSIS) reads. The ICNS holds PNGs only, under `iconutil`'s type codes.
- **Reproducible bytes, no metadata.** resvg runs as WebAssembly (`@resvg/resvg-wasm`, pinned exactly), so the
  pixels do not depend on the OS or CPU, and the ICO and ICNS containers are written by the script, with no other
  package. PNGs keep only their image chunks (no text, date or tool name). Running it twice gives the same bytes, and
  a unit test (`tests/unit/icons.test.ts`, also `pnpm icons --check`) fails when the committed files are stale. A
  resvg update may move pixels: regenerate and commit with it.
- **A distribution's own PNG keeps the old path**: electron-builder makes every platform's icon from it, and it is
  also the tray icon. A distribution without an icon gets the app's full set, tray included (`electron-builder.ts`
  `ownIcon`).

**The Linux window icon and Wayland.** `BrowserWindow({ icon })` gets the 256 px PNG (`resources/icon.png`; a larger
distribution PNG is scaled down first). On X11 it becomes `_NET_WM_ICON`. On Wayland a window has no icon of its own
in the core protocol: the shell matches the window's **app id** to a desktop entry and shows that entry's icon. As
seen with `WAYLAND_DEBUG=1` on KDE Plasma 6.8 (Wayland), Electron 45:
- sets the app id from `desktopName`: `anubis-emu` packaged (a distribution: its `name`), which matches the desktop
  entry and its `StartupWMClass`; unpackaged (`electron out/main/index.js`, dev and tests) it is `electron`;
- also sends the window icon through `xdg-toplevel-icon-v1` (KWin offers it), a 256 px buffer, packaged and
  unpackaged.
So the taskbar and Alt+Tab can show the desktop entry's icon when the entry is installed, and the window's own icon
where none matches: the same picture either way. What the panel draws was not looked at (the manual checklist has
it); the protocol traffic above was. GNOME (Mutter) has no `xdg-toplevel-icon-v1` today and relies on the
desktop entry alone.

**The desktop entry for `dist:dir`.** The deb and rpm install `build/icons/` into the hicolor theme as
`anubis-emu.png`, and their generated entry says `Icon=anubis-emu`. The plain `release/linux-unpacked/` installs
nothing, so the template `build/anubis-emu.desktop` names the icon by **absolute path** inside the release it already
points at: `Icon=/opt/anubis-emu/resources/icon.png` beside `Exec=/opt/anubis-emu/anubis-emu`. It needs no extra step
and nothing written outside the release folder, and it follows the release when it is replaced; the cost is one
256 px picture scaled down for small launcher sizes, where a hicolor install would use the drawn 16 to 32 px ones.

### Electron fuses; asar integrity
The packaged binary has RunAsNode, NODE_OPTIONS and the inspect flags off, and loads the app only from the asar.
`EnableEmbeddedAsarIntegrityValidation` stays off: Electron does not check it on Linux, and on macOS/Windows it needs
signing, which these unsigned builds do not have.

### Supply chain
Only `electron` and `node-pty` may run install scripts (`pnpm-workspace.yaml` `allowBuilds`), and no dependency release
younger than seven days is taken (`minimumReleaseAge`).

### Security boundary
The page is trusted only because it is our own bundled file under a strict CSP with no remote content. `pty:input`
writes any bytes to a shell, which a terminal app must allow, so a compromised page could run commands whatever the
launch API refuses. The launch validation protects against bad *external input* (launch files written by agents), not
against a compromised page.

## Distributions are configuration, not plugins

A downstream build (its own name, icon, defaults, bundled providers, a preset META) is made from a folder of data
given at build time (`ANUBIS_DISTRIBUTION`), never from code loaded at run time. The reasons: the security model
stays whole (the page loads only our bundle, main runs only our code, providers stay outside programs behind trust
and hashes); one schema (`src/shared/distribution.ts`) checks everything at build time; and a build without a
distribution behaves exactly as the app did before, which the unit tests pin.

- The resolved values are compiled in (`define`), not read from a file at start, so a packaged build cannot be
  re-branded by editing its resources.
- `name` drives every data folder. The hook recognises any handler in its own hooks folder, so an older build's
  handler under another file name is replaced rather than doubled.
- Bundled providers are trusted by the build (re-hashed at each start) but never made active on their own; the
  user still chooses.
- A META overlay may replace only the template's code paths; data paths and `.meta-version` stay the app's.
