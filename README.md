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
  The package adds a desktop entry. `pnpm dist:dir` builds only `release/linux-unpacked/` (to run in place; the
  template `build/anubis-emu.desktop` points a desktop entry at it).
- **macOS:** open the dmg and drag the app to Applications. The first start needs right-click → Open (unsigned).
- **Windows:** run the installer; SmartScreen asks first (More info → Run anyway).

Only one instance runs at a time: starting a second one focuses the first.

## Develop

```sh
pnpm install
pnpm dev              # Vite dev server + Electron, hot reload
pnpm typecheck
pnpm lint             # includes the "no HTML from outside" rules
pnpm test             # unit tests
pnpm test:e2e         # builds, then drives the app with Playwright on a throwaway profile
pnpm audit --prod     # the shipped dependencies
```

`pnpm test:real` (with `ANUBIS_REAL_DIR=<an empty scratch dir>`) starts a real, visible `claude` in a scratch repo
and spends usage: it is not part of the normal round. The META e2e test runs only when a META repo exists at
`~/dev/orchestrator` (or `ANUBIS_META_ROOT`).

There is no CI for macOS and Windows: before a release run
[.claude/docs/manual-test-checklist.md](.claude/docs/manual-test-checklist.md) on each. The reasons behind the less
obvious rules, and the code conventions, are in [.claude/docs/decisions.md](.claude/docs/decisions.md).

## Using it: what to know

- **A launch types a visible line, then presses Enter.** "New session", a launch card and Resume type the `claude …`
  line into the window's shell, where you see it, and press Enter 300 ms later. Turn off Settings → "Press Enter for
  me" to read each line and press Enter yourself.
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
- **The toolbar** above the terminals shows the active tab, **Next** (what needs you, then what to continue or start)
  and **Running** (every live Claude session as a tree; Enter or a click focuses it).
- **Quitting ends the shells.** If a session is busy or waiting for you, quitting asks first. After the next start a
  banner offers to resume every Claude session that was running (each window also offers **Resume**); nothing resumes on
  its own.
- **Notifications** (when the app is not focused): a window needs you, and, if enabled, a session finished its turn.
- **Jira** is read-only. The token goes into Settings → Jira, is stored encrypted by the OS secret store, and is
  refused on Linux when only plain-text storage is available. A **scoped token** (scopes `read:jira-work` and
  `read:jira-user`, made with "Create API token with scopes") through Atlassian's API gateway is the default; the
  site's cloud id is read from its public `/_edge/tenant_info` on Save. A classic token keeps working, with a note
  and a one-click switch.
- **Right-click** a terminal (copy, paste, select all, find, clear) or a pane header (rename, colour, split, resume,
  move to a tab, close). **The command palette** lists every action and window.

### Keyboard

App shortcuts never reach the shell. On Linux and Windows they all use Ctrl+Shift, so plain Ctrl keys stay the
shell's (Ctrl+B for tmux, readline and Claude Code); on macOS they use Cmd.

| Action | Linux, Windows | macOS |
|---|---|---|
| New Claude session | Ctrl+Shift+T | ⌘T |
| Split right / down (new shell) | Ctrl+Shift+E / Ctrl+Shift+O | ⌘D / ⇧⌘D |
| Sessions / Projects / Jira view | Ctrl+Shift+1 / 2 / 3 | ⌘1 / 2 / 3 |
| Show or hide the sidebar | Ctrl+Shift+B | ⌘B |
| Next / previous tab | Ctrl+PageDown / Ctrl+PageUp | ⇧⌘] / ⇧⌘[ |
| Copy / paste in a terminal | Ctrl+Shift+C / Ctrl+Shift+V | ⌘C / ⌘V |
| Find in a terminal | Ctrl+Shift+F | ⌘F |
| Zoom in / out / reset | Ctrl+Shift+= / Ctrl+Shift+- / Ctrl+Shift+0 | ⌘= / ⌘- / ⌘0 |
| Command palette | Ctrl+Shift+P | ⇧⌘P |
| Newline in Claude's prompt | Shift+Enter | Shift+Enter |

## Where data lives

| What | Linux | macOS | Windows |
|---|---|---|---|
| Layout, windows, session ids, settings, the encrypted Jira token (`state.json`) | `~/.config/anubis-emu/` | `~/Library/Application Support/anubis-emu/` | `%APPDATA%\anubis-emu\` |
| Logs (lifecycle and errors only, never terminal content) | `…/logs/` in the same folder | same | same |

Deleting that folder resets the app (layout, settings and the stored token).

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
