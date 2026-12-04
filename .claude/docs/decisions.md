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

### Shift+Enter bytes
In a window running Claude, Shift+Enter sends ESC CR, which Claude Code reads as a newline in its prompt box (the same
bytes its `/terminal-setup` binds). In a plain shell Shift+Enter stays Enter, because bash would read ESC CR as
Meta-Return.

### Parent links are validated by main
A window's `parentWinId` is kept only when the parent exists, is in the same tab, is not itself, and following parents
never loops. Main enforces it (`stateMerge.ts`), the page draws the same rule (`sessionsTree.ts`), so the page can never
save a tree main would have to guess about.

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
