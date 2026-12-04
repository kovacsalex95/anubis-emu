# D. Cross-platform: Linux, macOS, Windows (WSL)

**Goal:** the same app runs on Linux (primary), macOS, and Windows (experimental). On Windows every window is a WSL
shell and Claude Code runs inside Linux.

**Depends on:** B (services), C (`ProcessSource`, `LaunchFileIndex`). **Blocks:** G.

## Key idea: two path worlds
- **Shell world:** the paths the shell and `claude` see. POSIX on all three platforms (on Windows: inside the WSL
  distro). devRoot, metaRoot, window cwd, prompt and launch-file paths live here, in `state.json` and in every IPC
  message. Schemas keep requiring an absolute POSIX path (`PosixAbsPathSchema` in `src/shared/paths.ts`).
- **Host world:** what the Electron process can open with `fs`. Same as the shell world on Linux/macOS; on Windows
  `\\wsl.localhost\<distro>\…`.

Code that handles shell-world paths uses `path.posix` and does file access only through `HostFs`.

## 1. The Host interface (`src/main/host/`)
```ts
interface Host {
  kind: 'linux' | 'darwin' | 'wsl';
  init(): Promise<void>;                       // resolve login PATH, shell, home (wsl: distro, user shell)
  home: string;                                // shell world
  defaultDevRoot(): string; defaultMetaRoot(): string;
  spawnShell(o: { winId, cwd, cols, rows }): { pty: IPty; family: ShellFamily | null; shellName: string };
  isShellIdle(winId: string, pty: IPty): Promise<boolean>;
  closeShell(pty: IPty): void;
  exec(cmd: string, args: string[], o: { cwd?: string; timeoutMs: number; maxBuffer: number }): Promise<string>;
  findClaude(): Promise<string | null>;        // shell-world path
  processes: ProcessSource;
  shellPid(winId: string, pty: IPty): number | undefined;   // shell-world pid
  fs: HostFs;                                  // realpath/stat/lstat/readFile/readdir/watch on shell paths
  toHostPath(p: string): string;
  fromHostPath(p: string): string | null;      // dialog results → shell path
  supportsWatch: boolean;
  secretStoreHint(): string;                   // KWallet / Keychain / Windows credential text for Settings
}
```
`createHost(process.platform)` picks the implementation; `Services` gets one Host and passes it to PtyManager, Launcher,
StatusEngine, MetaBridge, ReadyJobs/LaunchFileIndex, `listRepos`, `readClaudeVersion`, `validateSpec`.

## 2. Linux
Today's behaviour, moved behind the interface:
- spawn `$SHELL -l` (absolute, else `/bin/bash`) with `sanitizeEnv`;
- `init()` resolves the login PATH once: `$SHELL -lic 'printf %s "$PATH"'` (5 s timeout, ignore failure) and uses it for
  `exec` and `findClaude` — a desktop launch has a short PATH;
- `processes`: `/proc` source (C); `shellPid` = `pty.pid`; `isShellIdle`: `pty.process` equals the shell basename, or
  stat's `tpgid == pgid` of the shell;
- `closeShell`: `pty.kill('SIGHUP')`; `fs` = node fs; `supportsWatch = true`.

## 3. macOS
- spawn `$SHELL -l` (zsh by default); same login-PATH resolution (GUI apps start with `/usr/bin:/bin:/usr/sbin:/sbin`);
  `findClaude` also checks `/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`, `~/.claude/local`;
- `processes`: `ps -axo pid=,ppid=,pgid=,tpgid=,comm=` (one exec per tick, parse; `comm` is a path → basename);
- `isShellIdle`: `pty.process` (node-pty supports it on macOS);
- app menu (`Menu.setApplicationMenu`): app menu (About, Hide, Quit → our confirm flow), Edit (undo/redo/cut/copy/paste/
  selectAll roles so inputs work), View (toggle devtools only unpackaged), Window (minimize, zoom). Linux/Windows keep
  no menu;
- `window-all-closed` still quits (the app owns the shells);
- safeStorage uses Keychain; the token check (`v11` prefix) stays Linux-only.

## 4. Windows through WSL (experimental)
Requirements: WSL 2 with a distro where `claude` (and `python3` for META) is installed.
- `init()`: `wsl.exe --list --quiet` (UTF-16LE output) → distros; setting `wsl.distro` (empty = default distro).
  In the distro: `sh -c 'printf "%s\n%s\n" "$HOME" "$(getent passwd "$(id -un)" | cut -d: -f7)"'` → home and login
  shell. No WSL → an error box with the install hint, then the app quits.
- spawn: `wsl.exe -d <distro> --cd <posix cwd> -e <login shell> -l`, env = sanitized Windows env plus
  `ANUBIS_WIN=<winId>`, `TERM`, `COLORTERM`, and `WSLENV=ANUBIS_WIN/u:TERM/u:COLORTERM/u`. (The sanitizer drops
  `ANUBIS_*`; the marker is added after sanitizing, on purpose.)
- `exec`: `wsl.exe -d <distro> [--cd <cwd>] -e <login shell> -lc 'exec "$0" "$@"' <cmd> <args…>` so PATH is the login
  PATH. Used for `claude agents --json`, `claude --version`, `python3 scripts/snapshot.py --json`.
- `processes` + `shellPid`: one fixed script (no user input) run per tick through `exec`:
  `ps -eo pid=,ppid=,pgid=,tpgid=,comm=` and, for each pid, `ANUBIS_WIN` read from `/proc/<pid>/environ` of login shells,
  printed as `W <winId> <pid>`. The map winId → Linux shell pid is cached until the shell exits.
- `isShellIdle`: from the same snapshot, `tpgid == pgid` of the window's Linux shell.
- paths: `toHostPath('/home/a/dev')` → `\\wsl.localhost\<distro>\home\a\dev`; `fromHostPath` accepts
  `\\wsl.localhost\<d>\…`, `\\wsl$\<d>\…` (same distro only) and `C:\x\y` → `/mnt/c/x/y`; anything else → null.
- `fs.realpath` runs `realpath -e` inside WSL (Windows cannot resolve Linux symlinks over 9P); results cached for 10 s,
  used at validation time only (the LaunchFileIndex cache keeps it out of polling loops). Other fs calls go through
  `toHostPath`.
- `supportsWatch = false` (no change notifications from the WSL share) → LaunchFileIndex polls every 5 s with its mtime
  cache.
- `closeShell`: `pty.kill()` (ends `wsl.exe`; Linux sends SIGHUP to the shell when its terminal goes away).
- `app.setAppUserModelId('io.github.kovacsalex95.anubis-emu')` so notifications show; safeStorage uses DPAPI.

## 5. Shared and renderer
- `src/shared/paths.ts`: `PosixAbsPathSchema`, `posixBasename`, `shortenHome(p, home)`. Replace `split('/').pop()` in
  `NewSessionDialog`, `LaunchCards`, `sessionsTree.ghostLabel`, and `PaneHeader.shortPath`.
- Platform-aware text: KWallet hints only on Linux (`JiraSettings`, `jira/service.ts` messages use
  `host.secretStoreHint()`); quit dialog says "ends every shell" without "SIGHUP".
- `dialog:pickPromptFile` / `dialog:pickFolder`: `defaultPath` via `toHostPath`, result via `fromHostPath` (null → error
  "pick a file inside WSL").
- Settings: `wsl.distro` shown only on Windows.

## Tests
- `tests/unit/host-paths.test.ts`: WSL path mapping both ways, other distro refused, drive letters, spaces.
- `tests/unit/host-ps.test.ts`: macOS `ps` parser; WSL script output parser (shell marker lines, garbage lines skipped).
- `tests/unit/host-wsl.test.ts`: spawn arguments and env (`WSLENV`), exec wrapper, `--list` UTF-16 decoding.
- Existing launcher/status/meta/readyJobs tests run against a `FakeHost`.
