# Anubis (anubis-emu)

An Electron app that holds terminal windows for Claude Code sessions, launches them by **visibly typing** the
command, shows each session's status, and puts an orchestrator's (META's) projects and your Jira sprint beside them.
It reads the META orchestrator repo; it writes one only to install or upgrade it, when you ask.

## Platforms

| Platform | Status | Shells run in | Secret store (Jira token) |
|---|---|---|---|
| Linux | primary (developed on Fedora/KDE) | your login shell | KWallet or GNOME Keyring (plain-text storage is refused) |
| macOS | supported, unsigned build | your login shell (zsh by default) | the macOS Keychain |
| Windows | **experimental** | a login shell in **WSL 2** | Windows (DPAPI) |

Shells must be bash, zsh or fish for launch lines (other shells work as plain terminals).

**Windows:** every window is a shell in your WSL distro (the default one, or the one set in Settings → General), and
Claude Code runs there, so install `claude` (and `python3` for META) **inside the distro**. Folders in Settings are
Linux paths (`/home/you/dev`). Without WSL the app says so and quits.

## Install

Builds are made on each platform for itself (the terminal library is native):

```sh
pnpm install          # Linux: also rebuilds node-pty for Electron; macOS/Windows use node-pty's prebuilds
pnpm dist:linux       # release/*.rpm, release/*.deb and release/linux-unpacked/ (rpm needs rpmbuild)
pnpm dist:mac         # release/*.dmg (x64 and arm64), unsigned
pnpm dist:win         # release/*-experimental-setup.exe, unsigned
```

- **Linux:** install the rpm (`sudo dnf install release/anubis-emu-*.rpm`) or deb (`sudo apt install ./release/anubis-emu_*.deb`).
  The package adds a desktop entry and the icon. `pnpm dist:dir` builds only `release/linux-unpacked/`, to run in
  place: copy it to `/opt/anubis-emu/` and `build/anubis-emu.desktop` to `~/.local/share/applications/`. That entry
  points at the program and its icon there (`/opt/anubis-emu/resources/icon.png`); for another folder, change its
  `Exec`, `TryExec` and `Icon` lines.
- **macOS:** open the dmg and drag the app to Applications. The first start needs right-click → Open (unsigned).
- **Windows:** run the installer; SmartScreen asks first (More info → Run anyway).

Only one instance runs at a time: starting a second one focuses the first.

## Develop

```sh
pnpm install
pnpm dev              # Vite dev server + Electron, hot reload
pnpm typecheck
pnpm lint             # includes the "no HTML from outside" rules
pnpm test             # unit tests (they also fail when the committed icons are stale)
pnpm icons            # after changing icon.svg, icon-tile.svg, icon-small.svg or tray.svg: redraws build/'s icons
pnpm test:e2e         # builds, then drives the app with Playwright on a throwaway profile
pnpm audit --prod     # the shipped dependencies
```

`pnpm test:real` (with `ANUBIS_REAL_DIR=<an empty scratch dir>`) starts a real, visible `claude` in a scratch repo
and spends usage: it is not part of the normal round. The META e2e test runs only when a META repo exists at
`~/dev/orchestrator` (or `ANUBIS_META_ROOT`).

There is no CI for macOS and Windows: before a release run
[.claude/docs/manual-test-checklist.md](.claude/docs/manual-test-checklist.md) on each. The reasons behind the less
obvious rules, and the code conventions, are in [.claude/docs/decisions.md](.claude/docs/decisions.md).

## Distributions: your own branded build

A team can ship its own build of the app (its name, icon, defaults, a provider of its own and a preset META) from a
separate repository that keeps this one as a git submodule, without changing its code. That repository holds a
**distribution folder**, and the build is pointed at it:

```sh
ANUBIS_DISTRIBUTION=/abs/path/to/distribution pnpm dev        # or build, dist:linux, dist:dir, …
```

A relative path is taken from the folder the command runs in. Without the variable the build is this app as it is.
The folder's `distribution.json` is checked at build time (an error names the field), and everything it names is
staged into `out/distribution/`. [examples/distribution/](examples/distribution/) is a complete example:

```json
{
  "name": "example-dev",
  "title": "Example Dev",
  "appId": "com.example.example-dev",
  "description": "Example Co's terminal workspace for Claude Code sessions",
  "icon": "icon.png",
  "about": "Example Co's build of Anubis, with the team's defaults.",
  "helpUrl": "https://example.com/dev-handbook",
  "settings": { "workspaceRoots": ["~/dev"], "jiraSite": "your-site.atlassian.net", "autoEnter": true, "defaultPermissionMode": "auto" },
  "providers": ["providers/hello"],
  "meta": { "overlay": "meta" }
}
```

| Field | What it changes |
|---|---|
| `name` (required) | Lower-case words and dashes. The package, product and executable name, the desktop entry's file and window class, and the name of every data folder: userData (`~/.config/<name>`), the hook's folder and the events log (`~/.local/share/<name>/hooks`, `~/.local/state/<name>/events`). The OS secret store keys the Jira token by it too, so keep it stable once people use the build. |
| `title` | The name people see: window title, desktop entry, dialogs. Default `Anubis`. |
| `appId`, `description` | The reverse-DNS id (macOS, Windows) and the desktop entry's comment. |
| `icon` | A square PNG of 256 px or more (512 px or more is best), relative to the folder. electron-builder makes every platform's icon from it, and it is the tray icon too. Without it the build has the app's own icons: each platform's drawn set and the tray icons. |
| `about`, `helpUrl` | A line and an `https` "Help" link in Settings → General → About. |
| `settings` | Defaults for a **fresh profile**: `workspaceRoots` (absolute or `~/…`; only folders that exist are used, and with none the first-run dialog asks as usual), `jiraSite`, `autoEnter` ("Press Enter for me"), `defaultPermissionMode` (no bypass modes). A value already stored in the profile always wins, even an empty one. |
| `providers` | Provider folders shipped inside the build. Settings → Integrations → Providers lists them as trusted ("ships with the app"); they are hashed again at each start, as an update replaces their files, are never made active on their own, and cannot be removed. They live in the app's read-only resources, so a bundled provider must not write its own folder. Linux and macOS only: on Windows the shells (in WSL) cannot reach the app's resources, and they are skipped. |
| `meta.overlay` | A folder laid over the META template, in the template's own layout. It may only replace or add the template's **code** paths (`providers/meta/MANIFEST.code`), never `.meta-version` or data. Its `config.example.toml` presets every new install's `config.toml` (keep `jira_site = ""`, `workspace_roots = []` and `max_active_projects`: Install META… fills them in from its form). Install and Upgrade then use the overlaid template. |

When `name` differs from `anubis-emu`, Install META… also writes `[paths] events_dir` into the new `config.toml`,
since META's scripts look for this app's own events log by default. An instance installed by another build needs that
line added by hand.

Tests: `pnpm test` covers the parsing, staging and presets; `pnpm test:e2e:distribution` builds with the example and
starts it (the plain `pnpm test:e2e` round builds without one).

## Using it: what to know

- **A launch types a visible line, then presses Enter.** "New session", a launch card and Resume type the `claude …`
  line into the window's shell, where you see it, and press Enter 300 ms later. Turn off Settings → "Press Enter for
  me" to read each line and press Enter yourself.
- **Claude in a shell you already have.** A shell with no Claude Code running shows **Claude Code** and **Claude
  Session** at the top of its pane. Claude Code starts `claude` in that shell, where it is now, with an optional
  starter prompt (written to a file under the app's state folder and passed by path; kept 7 days) and the permission
  mode; the session is named after the branch's key or the folder. Claude Session opens New session with that folder
  and **This shell** as the target. Both hide while Claude runs there and come back when it ends; while a program
  holds the shell (vim, a build) they are disabled. A folder outside the work folders offers **Add as a work folder
  and continue**.
- **The line is cleared first.** Before typing, the app sends Ctrl+E, Ctrl+U, so anything half-typed at that prompt
  cannot merge into the command. It only types into a shell sitting at its prompt (a background job is fine).
- **The default permission mode is `auto`**, not Claude Code's `default`. New session offers default / acceptEdits /
  auto / plan; bypass modes can never be chosen. Change the default in Settings.
- **Work folders.** The first start asks which folders hold your git repositories (it proposes `~/dev` when that
  exists). New session lists the repositories one level under each of them, and every launch, launch file and
  project folder must be under one. Change the list in Settings → General. META is off until its folder is set there.
- **Status needs the app's hook.** Settings → Integrations installs a small Claude Code hook (Python 3) into
  `~/.claude/settings.json` where Claude Code runs (inside WSL on Windows). It shows the exact change first, keeps a
  backup, leaves your other hooks alone, and can remove itself. The hook appends one line per session event to the
  app's events log; without it, windows show busy and idle only.
- **One kind of project.** Whatever fills the Projects view (the active provider, a META folder, or the app's own
  list), every project looks and behaves the same: a key (a Jira key, or `NOJIRA-<slug>`), its repositories, one or
  more orchestrators, the same groups and the same row. Only the actions its source cannot do are left out (Edit and
  Delete are the built-in list's; Park, Archive and the rest follow a provider's capabilities). A META or provider
  project offers Park only when it is reassigned (assigned to someone else in Jira); a built-in one whenever open.
- **Several orchestrators.** `<KEY> · orch` is a project's first orchestrator; more are `<KEY> · orch <label>`, the
  label a short word or number (`api`, `frontend`, `2`). The main button (Focus, Continue, Start) targets the first;
  the small menu beside it lists them all and offers **New orchestrator…**, which asks for the label and starts it like
  Start does (a provider or META: `/start <KEY> <label>`; the built-in list: New session as `<KEY> · orch <label>`).
  **New session (no orchestrator)…** in the same menu opens New session for the project as `<KEY> · main` (a raw
  session, whatever the source; nothing is asked of the provider). In the Sessions tree a worker sits under the
  orchestrator that launched it (or that its launch file names), else under the key's first one.
- **Projects without a provider.** With no META folder set, the Projects view keeps its own list (`projects.json`):
  + Project (a Jira key or a slug, which becomes `NOJIRA-<slug>`), its repositories and an optional docs folder,
  Import… (plan folders, orchestrator repositories, recent sessions and the sprint, as a checklist), and one main
  button per row: **Start** (New session, prefilled), **Continue** (focus or resume the last session) or **Focus**.
  A Jira issue offers "Add to projects". Ready jobs are also looked for in each active project's docs folder; the
  launch-file format is in [docs/contracts/launch-file.md](docs/contracts/launch-file.md).
- **Providers.** A provider is an outside program (a folder with `anubis-provider.json`) that brings projects and
  actions; META is one. Settings → Integrations → Providers shows its exact commands and the lines it may type before
  you trust it, and pauses it when any of its files change. Its commands run with no shell, with a timeout and an
  output cap, where the shells run (inside WSL on Windows). One provider is active at a time; its snapshot fills the
  Projects view. Lines it asks to type go only to its own planner session (`claude -n "<its session name>"`, opened on
  demand in its folder), only when they match the patterns it declared, and only while that session is idle.
  **Protocol 1:** `snapshot` prints `{protocol: 1, generatedAt, statuses, projects: […], errors}`; a project has
  `key`, `title`, `status` and optionally `since`, `priority`, `nextStep`, `waitingOn`, `needsYou`, `assignee`,
  `reassigned`, `docs`, `repos`, `canStart`, `canStartReasons`, and **`orchestratorSessions`** (every
  orchestrator's session name, the main one first). The older single `orchestratorSession` is still read, as a
  one-item list, and the list wins when both are sent. `action` reads `{action, key?, args?}` on stdin; `start` with
  `args.label` asks for a further orchestrator, so a provider that offers it declares a pattern such as
  `^/start <key pattern>( [a-z0-9-]{1,20})?$` for the line it answers.
- **The META template** (`providers/meta/template/`) is a ready-made provider: a Claude Code "meta-orchestrator"
  folder with skills (`/day`, `/next`, `/start`, `/add`, `/close`, `/prio`, `/log`, `/report`) and standard-library
  Python scripts that track your projects in plain files, write each project's opening prompt and launch file, and
  answer Anubis's provider protocol (`scripts/provider.py`). English by default (`[me] language` in its
  `config.toml`). Settings → Integrations → Providers → **Install META…** copies it into a new folder (where the
  shells run), writes its `config.toml`, makes the first commit, trusts it and offers an import checklist.
  **Upgrade…** shows the code files that would change (your projects, journal, inbox, reports and `config.toml` are
  never touched), refuses while any of them has uncommitted changes, runs its migration and commits. When META's own
  hook is installed, **Replace META's hook…** swaps it for Anubis's. Its tests: `pnpm test:meta` (makes a venv with
  pytest).
- **Workspaces** are the tabs at the very top: workspace → tabs → tiled shells. Each holds its own tabs, and its
  **items**: projects, folders and Jira issues (below). Click one to show it, with the tab that was selected there; `+` makes a new,
  empty one (`Workspace N`); right-click renames, colours, turns **Automatic name** on or off (a rename turns it off) or
  deletes it (it asks first, and ends that workspace's shells; the last workspace stays); drag to reorder. **Every
  workspace keeps running** while another is shown. The Sessions tree, New tab, New session and the shell buttons
  work in the shown workspace; a tab's menu → **Move to workspace…** moves it with its windows. An older profile opens
  with everything in one workspace, "Main". Each workspace tab shows its busy and needs-you counts.
- **The Sessions view** shows only the shown workspace's tabs and their shells, under one button, **Tab**. Each tab
  ends with a **+ Shell** button (an empty tab too; hidden while the tab is collapsed): it shows that tab and opens a new
  shell there, split right of the tab's active pane. The arrow keys reach it like any row, and Enter or Space opens
  it. New Claude session is in the `⋯` menu, the command palette and its shortcut (Ctrl+Shift+T, ⌘T).
- **The Workspace view** (the left bar's fourth icon, Ctrl+Shift+4, ⌘4) is an overview of the shown workspace: its
  name and colour, then its **Folders** (the workspace's own folders, not the work folders in Settings), in their
  order, shortened with `~`. **Add** (the folder icon, or the button of an empty list) opens the same folder field as
  the picker: typed or Browse…, the same checks, and **Add as a work folder and continue**. Right-click a folder (or
  the menu key, or Shift+F10) for **Open a shell here** (a new tab with a shell in that folder), **Copy path** and
  **Remove from workspace…**; ↑/↓, Home and End move, and Delete does the same as Remove. Remove always asks first. Removing never closes a tab or
  ends a shell. A folder that no longer exists is marked "missing" and can still be removed. It follows the shown
  workspace, and its items wherever they change.
- **A workspace's items.** They are edited in the picker: a workspace's right-click menu → **Projects, folders,
  Jira…**, an empty workspace's button, or the palette's "Workspace: add …" (folders also in the Workspace view). It has three parts: every project of the Projects view, with a filter
  (those already in are ticked); a folder, typed (on Windows also `C:\…`) or picked with Browse… (which fills the field), which must exist
  under a work folder: one outside them offers **Add as a work folder and continue**; and a
  Jira issue by key (`ABC-123`), by link (`https://<site>/browse/ABC-123`, or one with `selectedIssue=ABC-123`), or by
  **search** (your own issues first, at most 20). The Projects view's row menu and a Jira issue's **Add to
  workspace…** tick or untick it in any workspace, or make a new one. Removing an item (the picker, the palette's "Workspace: remove …") never closes a tab or ends a session. What they do:
  - **a project** gets one tab per orchestrator in the workspace (its workers tiled beside it): the tab that holds it
    moves here, unless another workspace lists the project too; else a new tab named after it shows the project's
    main button (Start, Continue or Focus) until a window opens there. The workspace **follows the project**: an
    orchestrator started later (New orchestrator…, `/start <KEY> <label>`, its source, or a window you name
    `<KEY> · orch <label>`) gets its own tab in every workspace that lists the project, and its window opens in that
    tab (in the shown workspace when it lists the project, else in the first that does). Removing the project stops
    this; no tab is ever made twice, closed, or moved for it;
  - **folders** are the workspace's default folders: New session lists them first (and picks the first), and a new
    shell's folder picker lists them (preselected when no window is focused);
  - **Jira issues** are listed in the Jira view's "Workspace" section even when they are not in your sprint; **Start
    session** on an issue opens New session as `<KEY> · main` in the workspace's first folder.
  While a workspace's name is automatic, it follows its items: the first project's title, else the first Jira key,
  else the first folder's name, else `Workspace N`.
- **A new shell asks where.** Tab, a tab's + Shell, Split right or down (pane header, right-click, shortcut), "New shell here"
  and an empty tab's or workspace's New shell open a **folder picker** where the shell will be; nothing runs until
  you pick. It lists the folder the source shell is in now (after any `cd`; preselected, so **Enter** keeps opening
  where you are), the workspace's folders (`×` takes one out of the workspace), and home; ↑/↓ move, a click or Enter
  opens the shell there, in the same place. **Add folder…** checks a folder (typed or Browse…), adds it to the
  workspace and opens the shell there. Escape or the pane's `×` closes it, and a New tab whose picker is closed goes
  too. Launches (New session, launch files, Resume) know their folder and never ask.
- **New shells open where you are.** The preselected folder is the source shell's (the focused window, else the
  active tab's active window). It must exist and be under a work folder or your home, else the window's own folder
  is used; it is also saved, so a restart reopens the shell there. The pane's header shows the folder the shell is in
  now, read every 2 s for the shown tab (one batched `readlink` from `/proc` on Linux and inside WSL, one `lsof` on
  macOS), even outside the work folders (`cd /`); only an accepted folder is where new shells open.
- **Automatic names.** A shell is named after its folder and git branch (`example-app · main`), a Claude window after
  its session, and a tab after the project key its windows share, else the folder its shells share, else its first
  window. Names follow you (when a shell opens, a split or tab is made from it, a pane gets focus, and every few
  seconds for the visible tab) until you rename the tab or window. Each name is either automatic or yours: **Automatic
  name** in the pane's right-click menu and in the Sessions tree's tab and window menus turns updates back on (and
  renames at once) or off (keeping the name). **Double-click** a tab or window row in the Sessions tree, or a pane's
  title, to edit its name, its colour and Automatic name in one small editor (Enter or a click outside saves,
  Escape cancels); F2 still renames in place. A name you chose also stays when you launch Claude in that window. Older
  layouts keep their names: only `Tab N`, `shell N` and the first start's `Main` count as automatic.
- **Notes.** The Notes view (the left bar's last icon) lists the shown workspace's notes: plain Markdown files, one
  folder per workspace (below). **+ Scratch** makes `scratch-<n>.md` (the lowest free `n`) and shows it. A note opens
  **in place of the tab's shells**, which keep running behind it. The **Sessions** icon brings the shells back, and
  the **Notes** icon the note again; so does selecting a tab (by keyboard or from the palette). The note's `×` closes
  it. Each workspace remembers its open note, also across a restart. The note offers **Editor** (Monaco, with Markdown highlighting; Ctrl/⌘+click opens a link),
  **Split** (the editor beside its preview, scrolling together) and **Preview**, remembered per note. Typing is saved
  by itself (half a second after you stop, when the editor loses focus, and when you switch away); a note is at most
  5 MB. The preview renders GitHub-flavoured Markdown (tables, task lists); HTML in a note is shown as text, links open
  in your browser (http and https only), and images show their alt text. In the list, ↑/↓ move, Enter opens, **F2**
  or a double-click renames (`.md` is added; letters, digits, spaces, `.`, `-` and `_`; a name the system refuses,
  such as `CON` on Windows, says so and changes nothing), **Delete** asks and moves
  the note to the OS trash. Right-click: Rename, **Move to workspace ▸**, **Copy to workspace ▸** (a name taken there
  gets `-2`, `-3` …), **Export…** (writes a copy wherever you pick; the note stays, and the app never touches that
  copy) and Delete. Deleting a workspace says how many notes it has, and moves them to the trash too.
- **The toolbar** above the terminals shows the active tab, **Next** (what needs you, then what to continue or start)
  and **Running** (every live Claude session of every workspace as a tree, each tab named with its workspace; Enter or
  a click focuses it, switching workspace when needed).
- **The window keeps its size.** It reopens at the size you left it (its normal size: a maximized or full-screen
  window keeps the last size it had before), shrunk to fit the screen it opens on. Where it opens is up to your window
  manager: the position is never stored. A window closed maximized reopens unmaximized.
- **The title bar is the workspace bar.** The window has no system title bar: the top bar holds the **menu** (☰),
  the workspaces and `+`, then **minimize**, **maximize** and **close**. Drag its empty part to move the window;
  double-click it to maximize or restore. macOS keeps its own traffic lights at the left, and Windows its own caption
  buttons at the right (so Snap Layouts still work). The menu has **Settings…** (also Ctrl+, or ⌘,) and **Quit
  application**. If the bar does not suit your desktop, Settings → General → **Use the system window frame** brings
  back the system's title bar after a restart; the bar then keeps only the menu.
- **Close keeps the app running.** The close button (the bar's or the system's) hides the window to the **tray**;
  click the tray icon, or its menu's **Show**, to bring it back. Where the desktop has no tray (stock GNOME without
  the AppIndicator extension, found by asking D-Bus for a StatusNotifierItem host), close minimizes instead. Starting
  the app again also brings back a hidden or minimized window. Shells, sessions and notifications keep running
  meanwhile; on macOS the menu-bar icon and the Dock bring it back.
- **Quit application ends the shells.** Quit is in the menu, the tray icon's menu, the command palette and, on macOS,
  ⌘Q. If a session is busy or waiting for you, it asks first; closing the window never asks. Logging out or shutting
  down quits at once with no question (the shells end and the state is saved as on any quit). After the next start a
  banner offers to resume every Claude session that was running (each window also offers **Resume**); nothing resumes on
  its own.
- **Notifications** (when the app is not focused): a window needs you, and, if enabled, a session finished its turn.
- **Jira** is read-only. The token goes into Settings → Jira, is stored encrypted by the OS secret store, and is
  refused on Linux when only plain-text storage is available. A **scoped token** (scopes `read:jira-work` and
  `read:jira-user`, made with "Create API token with scopes") through Atlassian's API gateway is the default; the
  site's cloud id is read from its public `/_edge/tenant_info` on Save. A classic token keeps working, with a note
  and a one-click switch.
- **Right-click** a terminal (copy, paste, select all, find, clear), a pane header (rename, colour, split, resume,
  move to a tab, close) or a workspace tab. **The command palette** lists every action, workspace ("Switch to
  workspace …") and window.

### Keyboard

App shortcuts never reach the shell. On Linux and Windows they use Ctrl+Shift, so plain Ctrl keys stay the shell's
(Ctrl+B for tmux, readline and Claude Code); the few plain-Ctrl ones (Ctrl+PageUp/PageDown, Ctrl+,) send nothing a
shell uses. On macOS they use Cmd.

| Action | Linux, Windows | macOS |
|---|---|---|
| New Claude session | Ctrl+Shift+T | ⌘T |
| Split right / down (new shell) | Ctrl+Shift+E / Ctrl+Shift+O | ⌘D / ⇧⌘D |
| Sessions / Projects / Jira / Workspace / Notes view | Ctrl+Shift+1 / 2 / 3 / 4 / 5 | ⌘1 / 2 / 3 / 4 / 5 |
| Show or hide the sidebar | Ctrl+Shift+B | ⌘B |
| Next / previous tab (in the workspace) | Ctrl+PageDown / Ctrl+PageUp | ⇧⌘] / ⇧⌘[ |
| Next / previous workspace | Ctrl+Shift+PageDown / Ctrl+Shift+PageUp | ⌥⌘] / ⌥⌘[ |
| Workspace 1 … 9 | Ctrl+Shift+F1 … F9 | ⌥⌘1 … ⌥⌘9 |
| Copy / paste in a terminal | Ctrl+Shift+C / Ctrl+Shift+V | ⌘C / ⌘V |
| Find in a terminal | Ctrl+Shift+F | ⌘F |
| Zoom in / out / reset | Ctrl+Shift+= / Ctrl+Shift+- / Ctrl+Shift+0 | ⌘= / ⌘- / ⌘0 |
| Command palette | Ctrl+Shift+P | ⇧⌘P |
| Settings | Ctrl+, | ⌘, |
| Newline in Claude's prompt | Shift+Enter | Shift+Enter |

## Where data lives

| What | Linux | macOS | Windows |
|---|---|---|---|
| Workspaces, layout, windows, session ids, settings, the encrypted Jira token (`state.json`) | `~/.config/anubis-emu/` | `~/Library/Application Support/anubis-emu/` | `%APPDATA%\anubis-emu\` |
| Logs (lifecycle and errors only, never terminal content) | `…/logs/` in the same folder | same | same |
| Notes (`<workspace id>/<name>.md`, plain Markdown) | `…/notes/` in the same folder | same | same (on the Windows side, not in WSL) |

Deleting that folder resets the app (layout, settings, notes and the stored token).

The Claude Code hook lives where Claude Code runs (on Windows: inside the WSL distro):

| What | Linux, WSL | macOS |
|---|---|---|
| The hook handler (`anubis-events.py`) | `$XDG_DATA_HOME/anubis-emu/hooks/` (default `~/.local/share/…`) | `~/Library/Application Support/anubis-emu/hooks/` |
| The events log (`events-YYYY-MM.jsonl`) | `$XDG_STATE_HOME/anubis-emu/events/` (default `~/.local/state/…`) | `~/Library/Application Support/anubis-emu/events/` |
| The hook entries, and a backup of the file before the change | `~/.claude/settings.json`, `settings.json.anubis-bak` | same |

## Security model

- The page is our own bundled file under a strict CSP (no remote content, no inline scripts); Electron's sandbox,
  context isolation and fuses are on; navigation and new windows are blocked; every IPC call checks its sender and
  validates its arguments.
- A terminal must accept any keystroke (`pty:input`), so the real boundary is that the page cannot be taken over. The
  launch validation (folders under a work folder, prompt files by path, no control characters, whitelisted META
  commands) protects against bad **external** input: launch files written by agents, META's snapshot, Jira text.
- Text from META, Jira and launch files is only ever rendered as text.

## Updating Electron (at least monthly)

Each Electron major line gets security fixes for a limited time, and the page runs Chromium. Once a month:

```sh
pnpm update electron                 # newest release in the current major that is at least 7 days old
# or, for a new major: pnpm add -D electron@<major>
pnpm update                          # the rest, same 7-day rule (pnpm-workspace.yaml minimumReleaseAge)
pnpm install                         # Linux: rebuilds node-pty for the new Electron (postinstall)
pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e && pnpm audit --prod
pnpm dist:dir
```

Then a smoke test in the packaged app:

1. A new window opens a working login shell.
2. `vi` and `htop` draw correctly (full screen, colours), and quitting them leaves the prompt clean.
3. Resizing the app window (and dragging a split) re-flows the terminal; `htop` follows the new size.

If node-pty fails to load after an update, run `pnpm run rebuild` (it forces `electron-rebuild` for node-pty). After a major
update also re-run `pnpm exec electron-fuses read --app release/linux-unpacked/anubis-emu` and check the fuses set in
`build/afterPack.cjs`.

## License

MIT © Alex Kovacs. See [LICENSE](LICENSE).
