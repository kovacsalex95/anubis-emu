import type { IPty } from 'node-pty';
import { DIST } from '../distribution';
import type { ProcessSource } from '../proc';

export type HostKind = 'linux' | 'darwin' | 'wsl';

/** The app's folders in the shell's world. */
export type AppDirs = { data: string; state: string };

/** The folder name under the platform's data and state folders: the distribution's name (`anubis-emu` without one). */
export const APP_DIR_NAME = DIST.name;

/** XDG base directories (Linux, and Linux inside WSL): an absolute `$XDG_*_HOME` wins, else the spec's default. */
export function xdgAppDirs(home: string, env: { XDG_DATA_HOME?: string | undefined; XDG_STATE_HOME?: string | undefined }): AppDirs {
  const abs = (v: string | undefined) => (v && v.startsWith('/') ? v.replace(/\/+$/, '') || '/' : null);
  const data = abs(env.XDG_DATA_HOME) ?? `${home === '/' ? '' : home}/.local/share`;
  const state = abs(env.XDG_STATE_HOME) ?? `${home === '/' ? '' : home}/.local/state`;
  return { data: `${data}/${APP_DIR_NAME}`, state: `${state}/${APP_DIR_NAME}` };
}

/** macOS: both under `~/Library/Application Support/anubis-emu`. */
export function macAppDirs(home: string): AppDirs {
  const d = `${home === '/' ? '' : home}/Library/Application Support/${APP_DIR_NAME}`;
  return { data: d, state: d };
}

export type ExecOptions = { cwd?: string; timeoutMs?: number; maxBuffer?: number };

/**
 * Where the shells run, and how main reaches that world. Paths given to and returned from a Host are "shell paths":
 * POSIX, as the shell and `claude` see them. On Linux and macOS that is the machine itself; on Windows it is a WSL
 * distro, and `toHostPath` turns a shell path into one the app can open (`\\wsl.localhost\<distro>\…`).
 */
export interface Host {
  readonly kind: HostKind;
  /** Reads what the Host needs once (login PATH, the shell, WSL's distro and home). Throws when it cannot work. */
  init(): Promise<void>;
  /** The user's home in the shell's world. */
  readonly home: string;
  /**
   * The app's own folders in the shell's world (shell paths): `data` holds the Claude Code hook handler, `state` the
   * events log it writes. Linux and WSL: XDG (`~/.local/share`, `~/.local/state` unless set); macOS: Application Support.
   */
  appDirs(): AppDirs;
  /** Starts a login shell in `cwd` (a shell path that exists). `shell`: the shell's path in its world. */
  spawnShell(o: { winId: string; cwd: string; cols: number; rows: number }): { pty: IPty; shell: string };
  /** The shell's process id in the shell's world (WSL: the Linux pid, found from the window's marker). */
  shellPid(winId: string, pty: IPty): number | undefined;
  /**
   * The shell's current folder (a shell path), or null when it cannot be read. It is the shell's own folder even
   * while a program (claude, say) runs in the foreground: that is where a new shell beside it should start.
   */
  liveCwd(winId: string, pty: IPty): Promise<string | null>;
  /**
   * `liveCwd` for several shells in one go, with one process at most (Linux: none; macOS: one `lsof`; WSL: one
   * `wsl.exe`): the pane headers poll it (decisions.md "New shells open in the live folder"). Null for a shell whose
   * folder cannot be read.
   */
  liveCwds(shells: readonly { winId: string; pty: IPty }[]): Promise<Map<string, string | null>>;
  /** True when the shell sits at its prompt (it is the terminal's foreground process group). */
  isShellIdle(winId: string, pty: IPty, shell: string): Promise<boolean>;
  /** Ends a shell: SIGHUP on Linux and macOS, as a terminal closing a tab; ends `wsl.exe` on Windows. */
  closeShell(pty: IPty): void;
  /**
   * How to start `cmd args` in the shell's world with `execFile` (no shell): the program on this machine, its
   * arguments, and the cwd on this machine. `cwd` is a shell path. Linux and macOS: the program itself; Windows:
   * `wsl.exe` running it in the distro, in `cwd`, with the login PATH.
   */
  commandLine(cmd: string, args: readonly string[], cwd?: string): { file: string; args: string[]; cwd?: string };
  /** Runs a program in the shell's world with the login PATH, no shell, and resolves with its stdout. */
  exec(cmd: string, args: string[], o?: ExecOptions): Promise<string>;
  /** The `claude` executable (a shell path), or null. */
  findClaude(): Promise<string | null>;
  readonly processes: ProcessSource;
  toHostPath(p: string): string;
  /** A path the app got from the OS (a file dialog) as a shell path; null when the shell cannot see it. */
  fromHostPath(p: string): string | null;
  /** Where the shells run, for messages ("not visible inside …"): the WSL distro's name, else "this machine". */
  readonly where: string;
  /** Resolves symlinks of a shell path; null when it does not exist. */
  realpath(p: string): string | null;
  /** Whether `fs.watch` reports changes under shell paths. */
  readonly supportsWatch: boolean;
  /** Settings text naming the OS secret store. */
  secretStoreName(): string;
}

/**
 * A folder as `readlink /proc/<pid>/cwd` prints it: an absolute path, on the last line (a login profile may print
 * before it inside WSL). Linux marks a folder that was removed with ` (deleted)`; no shell can open there, so that
 * is null too.
 */
export function parseReadlink(out: string): string | null {
  const p = out.replace(/\r/g, '').split('\n').filter(Boolean).at(-1) ?? '';
  if (!p.startsWith('/') || p.endsWith(' (deleted)')) return null;
  return p;
}

/** The folder from `lsof -a -p <pid> -d cwd -Fn` (macOS): the first `n` field, an absolute path. */
export function parseLsofCwd(out: string): string | null {
  for (const line of out.split('\n')) {
    if (line.startsWith('n/')) return line.slice(1).replace(/\r$/, '');
  }
  return null;
}

/** The folders of many pids from `lsof -a -p <a>,<b>,… -d cwd -Fn` (macOS): each `p<pid>` line, then its `n` field. */
export function parseLsofCwds(out: string): Map<number, string> {
  const res = new Map<number, string>();
  let pid: number | null = null;
  for (const raw of out.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.startsWith('p')) pid = /^p(\d+)$/.test(line) ? Number(line.slice(1)) : null;
    else if (line.startsWith('n/') && pid !== null && !res.has(pid)) res.set(pid, line.slice(1));
  }
  return res;
}

/**
 * Inside WSL: each pid's folder in one run, one `<pid>\t<folder>` line each. A pid that has gone prints an empty
 * folder rather than dropping its line, so lines never shift to the wrong shell. The pids are its arguments
 * (integers, checked by the caller); nothing else goes into it.
 */
export const PID_CWDS_SCRIPT = 'for p; do printf "%s\\t%s\\n" "$p" "$(readlink "/proc/$p/cwd" 2>/dev/null)"; done';

/** `PID_CWDS_SCRIPT`'s output: pid → folder, for the lines with an absolute folder that still exists. */
export function parsePidCwds(out: string): Map<number, string> {
  const res = new Map<number, string>();
  for (const raw of out.split('\n')) {
    const m = /^(\d+)\t(\/.*)$/.exec(raw.replace(/\r$/, ''));
    if (m && !m[2]!.endsWith(' (deleted)')) res.set(Number(m[1]), m[2]!);
  }
  return res;
}

/** A pid a command line may carry. */
export const goodPid = (pid: number | undefined): pid is number => pid !== undefined && Number.isInteger(pid) && pid > 0;
