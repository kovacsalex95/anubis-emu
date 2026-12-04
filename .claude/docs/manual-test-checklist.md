# Manual test checklist

No CI covers macOS or Windows. Run this on each platform before calling a release good. Linux also runs
`pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e`.

Prepare: a scratch git repo under the dev root; `claude` installed (on Windows: inside the WSL distro).

## Every platform
1. Install the package; start it from the desktop/launcher (not a terminal) — the status bar shows a Claude Code version.
2. A new window opens a login shell in the expected folder; `echo $PATH` contains the dir `claude` is in.
3. `vi` and `htop` draw full screen with colours; quitting leaves a clean prompt. Resize the app and drag a split:
   `htop` follows.
4. Run `cat -v`, press every app shortcut (view switch, sidebar, new tab cycling): nothing is printed. Plain Ctrl+B
   prints `^B`.
5. New session → pick the scratch repo, name `TEST-1 · orch`, a prompt file → the line is typed, not run. Press Enter:
   status goes starting → busy → idle; Shift+Enter in Claude's prompt adds a newline.
6. Close the window while busy → confirm dialog. Quit with a busy session → quit dialog lists it.
7. Restart: the resume banner offers the session; Resume types `claude --resume …`.
8. Run `sleep 300 &` in a shell, then launch into it: allowed (background job is not "busy").
9. Copy (shortcut and right-click), paste, find, zoom in/out/reset.
10. Open 20+ windows across 3 tabs; switch tabs repeatedly: every visible terminal renders, no blank panes.
11. Settings: Esc with unsaved edits asks; a non-existent dev root shows a field error; Browse… picks a folder.
12. Jira: store a token, Test connection, sprint loads; restart → still configured.
13. With focus elsewhere, a permission prompt in Claude raises a "needs you" notification; clicking it shows the window.
14. META (if available): Projects lists projects; Start via META types `/start <KEY>` into META.

## Linux extras
- rpm (Fedora) and deb (Ubuntu) install; the desktop entry appears with the icon; a second launch focuses the first.
- Without KWallet/Secret Service, the Jira token is refused with the KWallet hint.

## macOS extras
- dmg: first open via right-click → Open (unsigned).
- Cmd+C/Cmd+V in Settings inputs work (Edit menu); Cmd+Q asks when sessions are busy.
- In a terminal, Cmd+V pastes **once** and Cmd+C copies the selection (the Edit menu's accelerators and the
  terminal's own handling must not both act; if they do, drop `copy`/`paste` from the terminal key handler on macOS).
- Cmd+B / Cmd+1 do not type anything into the shell; Ctrl+B reaches tmux.
- Keychain prompt appears when storing the Jira token.

## Windows (experimental) extras
- Without WSL: an error box says WSL 2 is needed (with the install hint) and the app quits.
- With WSL: windows open the distro's login shell in the Linux folder; the cwd shown is a Linux path.
- Prompt file Browse… inside `\\wsl.localhost\…` works; a `C:\` file is mapped to `/mnt/c/…`.
- Status dots follow the session (ps inside WSL); "needs you" works when META's hook writes events in the distro.
- Notifications show the app name (AppUserModelId).
