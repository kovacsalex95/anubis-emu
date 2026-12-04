# Decisions

Reasoning behind rules that are not obvious from the code. Code comments name the section.

## Launching

### Launch lines are typed visibly
A launch types `claude …` into the window's shell, where the user sees it. "Press Enter for me" (on by default; a
stored value is kept) sends Enter 300 ms later; with it off, the user reads the line and presses Enter. The app never
runs a command the user cannot see. The page has no "run
command" call; it sends a `LaunchSpec` and main builds the line from validated parts.

### Nothing typed contains control characters
A newline typed into a shell is an Enter key. Every string that ends up in a typed line is refused if it contains
C0/C1 control characters or U+2028/U+2029 (`launch/quote.ts`).

### The prompt is passed by path
The line contains `"$(cat '<path>')"`, not the prompt text: the shell reads the file. The file must be a readable regular
file under 120 KiB (Linux refuses one argument over 128 KiB).

### `default` permission mode adds no flag
Claude Code's CLI has no `--permission-mode default`; `default` means "no flag". Bypass modes cannot be chosen at all.

### Clearing the prompt line before typing
Before typing, the app sends Ctrl+E, Ctrl+U: end of line, then delete to the start. Ctrl+U alone (bash) only deletes
left of the cursor, so text right of the cursor would join the command.

## Sessions and status

### Needs-you rule
A window needs you when the newest hook event of its session is a `Notification` of type `permission_prompt` or
`idle_prompt` and `claude agents` does not report the session busy; or when `claude agents` itself says `waiting`.

### Resume needs a turn
Claude Code keeps no conversation for a session that never had a turn, so `--resume` of such a session fails. A window
records `talked` once its session was seen `busy` or META's hook wrote a `Stop` for it, and Resume is offered only then.

### Shift+Enter bytes
In a window running Claude, Shift+Enter sends ESC CR, which Claude Code reads as a newline in its prompt box (the same
bytes its `/terminal-setup` binds). In a plain shell Shift+Enter stays Enter, because bash would read ESC CR as
Meta-Return.

### Parent links are validated by main
A window's `parentWinId` is kept only when the parent exists, is in the same tab, is not itself, and following parents
never loops. Main enforces it (`stateMerge.ts`), the page draws the same rule (`sessionsTree.ts`), so the page can never
save a tree main would have to guess about.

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
is the project's, its name starts with `<KEY> · `, its real prompt path is under the project's real `docs` path, and the
spec passes the normal launch validation (cwd under devRoot, prompt readable). `note` is one line; `after` names a job
this one waits for (shown dimmed, "Launch anyway"). A bad file becomes a job that can only be dismissed.

### Reassigned projects
`reassigned === true` means the first Jira key's assignee is someone else. `null` means nobody checked, so it is not
treated as reassigned.

### Collapsed groups
Some Projects groups (Parked) start collapsed. `settings.ui.collapsedGroups` stores the groups the user flipped from
their default, so changing a default later does not invert everyone's choice.

## Packaging and security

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
