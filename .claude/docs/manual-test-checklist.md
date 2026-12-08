# Manual test checklist

anubis-emu has no CI for macOS or Windows. Run this on each platform before calling a release good. Linux also runs
`pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e`.

Prepare: a scratch git repo under a work folder; `claude` and `python3` installed (on Windows: inside the WSL distro);
a fresh profile, so the first-run steps show.

## Every platform
1. Install the package; start it from the desktop/launcher (not a terminal) — the status bar shows a Claude Code version.
   The first start asks for work folders (proposing `~/dev` when it exists).
2. A new window opens a login shell in the expected folder; `echo $PATH` contains the dir `claude` is in.
3. `vi` and `htop` draw full screen with colours; quitting leaves a clean prompt. Resize the app and drag a split:
   `htop` follows.
4. Run `cat -v`, press every app shortcut (view switch, sidebar, new tab cycling): nothing is printed. Plain Ctrl+B
   prints `^B`.
5. Settings → Integrations → install the hook: the exact change to `~/.claude/settings.json` is shown first; after Yes
   the file has the app's entries and a `settings.json.anubis-bak` backup.
6. New session → pick the scratch repo, name `TEST-1 · orch`, a prompt file → the line is typed, then Enter follows
   ("Press Enter for me" is on). Status goes starting → busy → idle; Shift+Enter in Claude's prompt adds a newline.
   Turn "Press Enter for me" off: the next launch types the line and waits for your Enter.
   In a fresh shell (Windows: inside WSL; macOS: check the buttons grey out while `vim` runs, `tpgid` from `ps`),
   the pane header shows **Claude Code** and **Claude Session** (icons only on a narrow pane). `vim` there: both
   disabled, "The shell is busy". Claude Code with a two-line starter prompt: `claude … "$(cat '…/prompts/…')"` is
   typed into that shell, Claude gets both lines, the window is named after the folder; the buttons hide while it
   runs and come back after `/exit`. Claude Session: New session with "This shell" and the folder filled in; it
   starts in that shell. `cd /tmp` then Claude Code: refused, and Add as a work folder and continue starts it.
7. Close the window while busy → it hides (or minimizes), no question. Quit application with a busy session → the quit dialog lists it.
8. Restart: the resume banner offers the session; Resume types `claude --resume …`.
9. Run `sleep 300 &` in a shell, then launch into it: allowed (background job is not "busy").
10. Copy (shortcut and right-click), paste, find, zoom in/out/reset.
11. Open 20+ windows across 3 tabs; switch tabs repeatedly: every visible terminal renders, no blank panes.
12. Settings: Esc with unsaved edits asks; a non-existent work folder shows a field error; Browse… picks a folder.
13. Jira: store a scoped token (the cloud id is filled in on Save), Test connection, sprint loads; restart → still
    configured.
14. With focus elsewhere, a permission prompt in Claude raises a "needs you" notification; clicking it shows the window.
15. Projects without a provider: + Project, then Start opens New session prefilled; Import… offers a checklist.
16. Settings → Providers → Install META… into a new folder: it is trusted and Projects lists its projects; Start via
    META types `/start <KEY>` into META. Edit one of its command files: the provider is paused until trusted again.
17. Workspaces: + makes `Workspace N`; a long job started in one finishes while another is shown; each keeps its
    selected tab across switches and a restart; the next / previous / 1…9 workspace keys switch and type nothing
    into the shell.
18. `cd` into a subfolder of the scratch repo, then split right, use the tab's + Shell button and New tab: each shows a
    folder picker with the subfolder first and selected; Enter opens the shell, and `pwd` in each prints the subfolder (macOS: `lsof`; Windows: `readlink` inside WSL). ↓ picks a workspace folder or home instead; Escape and the
    picker's `×` leave no window (a New tab's picker takes its tab with it); quitting with a picker open and starting
    again shows no empty pane. The pane shows `<repo> · <branch>`;
    after `cd ..` and a click on another pane and back, the name follows. Rename it: it stops; right-click →
    Automatic name brings it back. With the shell renamed, `cd` into another folder: the pane's folder follows within
    about 2 s without a click; `cd /` shows `/` there, while a split still opens in the last accepted folder (Windows:
    `cd /mnt/c/…` shows it too; macOS: no visible slowdown with several panes). Double-click a tab row, a shell row and a pane's title: one editor with the name
    (selected), the colours and Automatic name; Enter saves both name and colour, Escape keeps both.
19. A project's main-button menu → New orchestrator… → `api`: META gets `/start <KEY> api` (built-in list: New
    session as `<KEY> · orch api`); its workers show under it in the Sessions tree, the main button still Focuses the
    first orchestrator. The same menu's New session (no orchestrator)… opens New session as `<KEY> · main`.
20. The Sessions view shows only the tabs and shells, under one Tab button, each tab ending in a + Shell button (no items lists, no `+ Session`; New
    Claude session is in its `⋯` menu). A new workspace → Add projects, folders, Jira… (later: right-click its tab →
    Projects, folders, Jira…, or a new shell's picker → Add folder…, which also opens the shell there): tick a project (its orchestrator's tab opens, or a tab with
    Start), add a folder with Browse… (it fills the field; Add stores it; a folder outside the work folders is refused, the
    error shows under the input and offers Add as a work folder and continue), find a Jira issue by key, by
    link and by a search with quotes in it. New tab there opens in the folder (`pwd`); New session lists it first. The
    Jira view shows the issue under "Workspace". Restart: the items are kept. Remove each in the picker: every tab stays.
21. Two workspaces list the same project; its menu → New orchestrator… → `web`: once its source lists `web` (or a
    window named `<KEY> · orch web` opens), both workspaces have a `<KEY> · orch web` tab; its window opens in the
    shown workspace's tab. Restart: no tab doubled. Remove the project from one workspace, start `db`: only the other
    gets a tab.
22. Resize the window, quit, start again: the same size, wherever the window manager puts it. Maximize it and quit:
    it reopens unmaximized at the earlier size. Shrink the screen (or move to a smaller monitor) with a large size
    stored: the window fits the screen. In the Sessions tree, a tab's + Shell (click, and ↓ to it then Enter) opens
    the picker in that tab, showing it first when another tab is shown.
23. Ctrl+Shift+4 (⌘4): the Workspace view shows the shown workspace's name and colour and its folders. Add one typed
    (on Windows also `C:\…` and `\\wsl.localhost\…`), one with Browse…, and one outside the work folders (Add as a
    work folder and continue). Right-click → Open a shell here: a new tab, `pwd` is that folder. Copy path, then paste.
    Delete a folder on disk, focus the app again: it shows "missing"; remove it. ↑/↓, Delete (asks), Shift+F10. Switch
    workspace: the list follows. Restart: kept.
24. Notes (Ctrl+Shift+5 / ⌘5): + Scratch opens `scratch-1.md` in place of the shells; type, wait a second, and the
    file under `<userData>/notes/<workspace id>/` has it. Split and Preview render a table and a task list; Ctrl/⌘+click
    a URL in the editor opens the browser. Ctrl+Shift+P / ⇧⌘P in the editor opens the app's palette. Delete a note:
    it is in the OS trash and can be restored. Export…: the save dialog starts in the workspace's first folder, and
    the copy is written there. Delete a workspace with notes: the dialog counts them, and its folder is in the trash.
25. The title bar: the menu (☰), the workspace tabs and `+`, then the window buttons (Linux: the app's own; macOS:
    the traffic lights at the left; Windows: the native caption buttons at the right). Drag the bar's empty part: the
    window moves; double-click it: maximized, again: restored; the maximize button's icon follows. Click and
    drag-reorder workspace tabs; right-click one. Resize from every edge and corner. Shrink the window to its
    smallest: the buttons never overlap the tabs (the tabs scroll). The menu → Settings… opens Settings, as does
    Ctrl+, (⌘,), also from a focused terminal (`cat -v` prints nothing); the left bar has no Settings icon. Tab to
    the menu and the window buttons: each has a tooltip and works with Enter.
26. Close (the bar's ×): the window hides to the tray (or minimizes where there is none: Linux extras); shells keep
    running, a finishing session still notifies, and clicking the notification shows the window. The tray icon: a
    click shows and focuses the window; right-click → Show, Quit application. Start the app again from the launcher:
    the hidden or minimized window comes back. With a session busy: the menu → Quit application asks (Cancel keeps
    everything); so do the tray's Quit and the palette's "Quit application"; closing never asks.
27. Settings → General → Use the system window frame (it says "takes effect after a restart"), Save, quit, start:
    the system's title bar is back, the workspace bar has only the menu and is no drag region. The system's close
    button hides to the tray (or minimizes), exactly like the app's. Turn it off again.

## Linux extras
- rpm (Fedora) and deb (Ubuntu) install; the desktop entry appears with the icon; a second launch focuses the first.
- **The icon, KDE and GNOME**: the launcher (Kickoff, Activities) shows the jackal on its dark tile, sharp in the
  list (small) and the grid (large); the taskbar or dock and Alt+Tab show the same while the app runs, not a generic
  or Electron icon. `pnpm dist:dir`: copy `release/linux-unpacked/` to `/opt/anubis-emu/` and
  `build/anubis-emu.desktop` to `~/.local/share/applications/`: the launcher and taskbar show the logo too.
- **The tray icon, light and dark** (KDE: Breeze and Breeze Dark; GNOME with AppIndicator: light and dark style): the
  gold head with its dark rim and the `>` cut out reads on both panels, and is not blurred.
- **KDE Plasma, Wayland** (the default session): items 23–25. The frameless window keeps KWin's shadow and rounded
  corners, resizes from every edge and corner, snaps when dragged to the top, left or right screen edge, and a
  double-click on the bar maximizes. The tray icon shows in the system tray.
- **KDE Plasma, X11** (an X11 session, or `--ozone-platform=x11` under Wayland): the same as Wayland.
- **GNOME with the AppIndicator extension** (Ubuntu's default): the tray icon shows in the top bar; close hides.
- **GNOME without it** (stock Fedora): no tray icon; close minimizes; the dock/Activities and starting the app again
  bring the window back. The log says `tray {"available":false}`.
- **Logout with a busy session, KDE and GNOME**: start a Claude session that is working, close the window (it hides
  or minimizes), then log out. The logout is not held up and no question appears; after logging back in and
  starting the app, the resume banner offers the session, and the log ends with `session end {"reason":"SIGTERM"}`
  (or SIGHUP) and `app quit`.
- Without KWallet/Secret Service, the Jira token is refused with the KWallet hint.

## macOS extras
- dmg: first open via right-click → Open (unsigned). The dmg window, the app in Finder (list and icon view), the
  Dock and ⌘Tab show the jackal on its dark rounded square, the same size as other apps' icons.
- The menu-bar icon is the black head with the `>` cut out, drawn as a template: white on a dark menu bar, black on a
  light one (System Settings → Appearance), and sharp on a Retina screen.
- Cmd+C/Cmd+V in Settings inputs work (Edit menu); Cmd+Q asks when sessions are busy.
- The traffic lights sit at the bar's left, centred in it, with the menu and the workspace tabs after them; the
  green button still goes full screen and tiles. The red button hides the window (no question); the menu-bar icon
  (a click, or its Show) and the Dock icon bring it back; full screen, then the red button: the window leaves full
  screen and hides (no black Space left behind).
- In a terminal, Cmd+V pastes **once** and Cmd+C copies the selection (the Edit menu's accelerators and the
  terminal's own handling must not both act; if they do, drop `copy`/`paste` from the terminal key handler on macOS).
- Cmd+B / Cmd+1 do not type anything into the shell; Ctrl+B reaches tmux.
- ⌥⌘] / ⌥⌘[ and ⌥⌘1…9 switch workspaces and type no character into the shell.
- Keychain prompt appears when storing the Jira token.
- In a note, ⌘C / ⌘V / ⌘F are the editor's copy, paste and find; ⌘B and ⌘5 still toggle the sidebar and show Notes.
- Window size: resize, ⌘Q, reopen: the same size. Green-button full screen, ⌘Q, reopen: a normal window at the earlier
  size (full screen is not restored). On a laptop screen after an external monitor: the window fits the screen.

## Windows (experimental) extras
- Without WSL: an error box says WSL 2 is needed (with the install hint) and the app quits.
- The icon at display scaling 100 % and 150 % (Settings → System → Display): the installer, the Start menu entry,
  Explorer (the exe in details, medium and large icons), the taskbar and Alt+Tab show the jackal on its dark tile,
  sharp (the 16 to 32 px sizes are the simplified drawing, with a thick `>`).
- The notification-area icon, with Windows in light and in dark mode (Settings → Personalization → Colors): the gold
  head with its dark rim reads on both taskbars, at 100 % and at 150 %.
- With WSL: windows open the distro's login shell in the Linux folder; the cwd shown is a Linux path.
- Close windows every way (pane `×`, the tree's `×`, right-click → Close window, Close tab, deleting a workspace),
  including a split just made: the app stays up (a double kill of a ConPTY used to crash it, `0xc0000374`).
- Prompt file Browse… inside `\\wsl.localhost\…` works; a `C:\` file is mapped to `/mnt/c/…`.
- Workspace folders (DevTools open: no unhandled rejection in the console at any step). In the workspace's
  "Projects, folders, Jira…" dialog:
  - Browse… inside `\\wsl.localhost\<distro>\…` under a work folder: the field shows its Linux path (`/home/…`),
    no error; Add stores it.
  - Browse… in another distro (or a network share): the field stays empty and "This folder is not visible inside
    <distro>" shows right under the input.
  - Browse… on `C:\…`: the field shows `/mnt/c/…`; outside the work folders the error offers **Add as a work folder
    and continue** (its tooltip warns that `/mnt/…` is slow); one click adds both the work folder (Settings → General
    lists it) and the workspace folder.
  - Typed `C:\Users\<you>\…`, `C:/Users/<you>/…`, `/mnt/c/Users/<you>/…` and `~/dev/x`: each is checked (the Add
    button reads "Checking…" while `wsl.exe` runs); the first three name the same `/mnt/c/…` folder; `~/dev/x`
    resolves to the distro's home.
- Status dots follow the session (ps inside WSL); "needs you" works with the app's hook installed inside the distro
  (its handler under the distro's `~/.local/share/anubis-emu/hooks/`).
- Notifications show the app name (AppUserModelId).
- Notes live under `%APPDATA%\anubis-emu\notes\` (the Windows side, not WSL). Export… starts in the workspace's
  first folder as `\\wsl.localhost\<distro>\…`, and the copy is written there; Delete puts the note in the Recycle Bin.
- Notes: rename a note to `CON`, then to `nul.txt`: each says "This name can't be used on this system (…)" with an
  error code; the note keeps its name and content, the list is unchanged, and no stray file is in
  `%APPDATA%\anubis-emu\notes\<workspace id>\`. Then rename it to `Ideas`: that works.
- The title bar: Windows 11's native minimize, maximize and close sit at the bar's right, in the bar's colours;
  hovering maximize shows **Snap Layouts**; Win+↑/←/→ snap. The close button hides the window to the notification
  area's icon (a click shows it). Shutting Windows down or signing out with the app running quits it with no
  question and does not hold up the shutdown.
- Ctrl+Shift+F1…F9 and Ctrl+Shift+PageUp/PageDown switch workspaces; AltGr characters (e.g. `@` on a German
  layout) still type into the shell.
- Window size: resize, quit, reopen: the same size. Maximize, quit, reopen: a normal window at the earlier size; with
  display scaling at 150 % the size is the same as at 100 % in logical pixels (no growing or shrinking on each start).
  Snap to half the screen (Win+←), quit, reopen: the snapped size comes back as a normal window.
