import { execFile } from 'node:child_process';
import { existsSync, readlinkSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, delimiter, posix } from 'node:path';
import * as nodePty from 'node-pty';
import type { IPty } from 'node-pty';
import { sanitizeEnv } from '../env';
import { realOrNull } from '../fsutil';
import { log } from '../log';
import { LinuxProcSource, PsProcSource, readStat, type ProcessSource } from '../proc';
import { goodPid, macAppDirs, parseLsofCwd, parseLsofCwds, parseReadlink, xdgAppDirs, type AppDirs, type ExecOptions, type Host } from './types';

const PATH_MARK = '__ANUBIS_PATH__';

/** The user's login shell: $SHELL, else the account's shell, else the platform's default. */
export function resolveShell(platform: 'linux' | 'darwin', env: NodeJS.ProcessEnv = process.env): string {
  if (env.SHELL?.startsWith('/')) return env.SHELL;
  try {
    const sh = userInfo().shell;
    if (sh?.startsWith('/')) return sh;
  } catch {
    // no passwd entry
  }
  return platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
}

/** The login shell's PATH entries first, then the current ones, without duplicates. */
export function mergePath(login: string, current: string | undefined): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const d of [...login.split(':'), ...(current ?? '').split(delimiter)]) {
    if (!d || seen.has(d)) continue;
    seen.add(d);
    out.push(d);
  }
  return out.join(':');
}

/** The PATH value printed by a login shell after our marker, or null. */
export function parseLoginPath(stdout: string): string | null {
  const i = stdout.lastIndexOf(PATH_MARK);
  if (i < 0) return null;
  const p = stdout.slice(i + PATH_MARK.length).split('\n')[0]!.trim();
  return p.includes('/') ? p : null;
}

type Run = (cmd: string, args: string[], o?: ExecOptions) => Promise<string>;

function run(cmd: string, args: string[], o: ExecOptions = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { cwd: o.cwd, timeout: o.timeoutMs ?? 30_000, maxBuffer: o.maxBuffer ?? 8 * 1024 * 1024, env: sanitizeEnv(process.env), windowsHide: true },
      (err, stdout) => (err ? reject(err) : resolve(String(stdout))),
    );
  });
}

/**
 * Linux and macOS: the shells run on this machine. Shell paths are the machine's paths. A desktop launch starts the
 * app with a short PATH (macOS: /usr/bin:/bin:/usr/sbin:/sbin), so `init` takes the login shell's PATH for
 * everything the app runs itself (`claude`, `python3`).
 */
export class PosixHost implements Host {
  readonly home: string;
  readonly processes: ProcessSource;
  readonly supportsWatch = true;
  private readonly shell: string;
  private readonly run: Run;
  private readonly readlink: (p: string) => string;

  /** `run` and `readlink` are for tests (fakes of `execFile` and `fs.readlinkSync`). */
  constructor(
    readonly kind: 'linux' | 'darwin',
    opts: { run?: Run; readlink?: (p: string) => string } = {},
  ) {
    this.run = opts.run ?? run;
    this.readlink = opts.readlink ?? ((p) => readlinkSync(p, 'utf8'));
    this.home = homedir();
    this.shell = resolveShell(kind);
    this.processes = kind === 'linux' ? new LinuxProcSource() : new PsProcSource((c, a) => this.exec(c, a, { timeoutMs: 5000 }));
  }

  async init(): Promise<void> {
    try {
      const out = await this.run(this.shell, ['-lc', `printf '${PATH_MARK}%s\\n' "$PATH"`], { timeoutMs: 5000, maxBuffer: 256 * 1024 });
      const p = parseLoginPath(out);
      if (p) process.env.PATH = mergePath(p, process.env.PATH);
    } catch {
      log('warn', 'login PATH not read');
    }
  }

  appDirs(): AppDirs {
    return this.kind === 'darwin' ? macAppDirs(this.home) : xdgAppDirs(this.home, process.env);
  }

  spawnShell(o: { winId: string; cwd: string; cols: number; rows: number }): { pty: IPty; shell: string } {
    const pty = nodePty.spawn(this.shell, ['-l'], { name: 'xterm-256color', cols: o.cols, rows: o.rows, cwd: o.cwd, env: sanitizeEnv(process.env) });
    return { pty, shell: this.shell };
  }

  shellPid(_winId: string, pty: IPty): number | undefined {
    return pty.pid;
  }

  /** Linux: the `/proc/<pid>/cwd` link (instant). macOS has no `/proc`: `lsof` (about 50–100 ms), so only on demand. */
  async liveCwd(_winId: string, pty: IPty): Promise<string | null> {
    const pid = pty.pid;
    if (!Number.isInteger(pid) || pid <= 0) return null;
    try {
      if (this.kind === 'linux') return parseReadlink(this.readlink(`/proc/${pid}/cwd`));
      return parseLsofCwd(await this.run('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { timeoutMs: 3000, maxBuffer: 64 * 1024 }));
    } catch {
      return null;
    }
  }

  /** Linux: each `/proc` link (instant). macOS: one `lsof` for every pid; when it fails (a pid has gone), one each. */
  async liveCwds(shells: readonly { winId: string; pty: IPty }[]): Promise<Map<string, string | null>> {
    const res = new Map<string, string | null>(shells.map((s) => [s.winId, null]));
    const live = shells.filter((s) => goodPid(s.pty.pid));
    if (this.kind === 'linux' || live.length <= 1) {
      for (const s of live) res.set(s.winId, await this.liveCwd(s.winId, s.pty));
      return res;
    }
    try {
      const out = parseLsofCwds(await this.run('lsof', ['-a', '-p', live.map((s) => s.pty.pid).join(','), '-d', 'cwd', '-Fn'], { timeoutMs: 3000, maxBuffer: 256 * 1024 }));
      for (const s of live) res.set(s.winId, out.get(s.pty.pid) ?? null);
    } catch {
      for (const s of live) res.set(s.winId, await this.liveCwd(s.winId, s.pty));
    }
    return res;
  }

  async isShellIdle(_winId: string, pty: IPty, shell: string): Promise<boolean> {
    if (this.kind === 'linux') {
      const st = readStat(pty.pid);
      if (st?.tpgid !== undefined && st.tpgid > 0) return st.tpgid === pty.pid;
    }
    try {
      return basename(pty.process).replace(/^-/, '') === basename(shell);
    } catch {
      return false;
    }
  }

  closeShell(pty: IPty): void {
    pty.kill('SIGHUP');
  }

  commandLine(cmd: string, args: readonly string[], cwd?: string): { file: string; args: string[]; cwd?: string } {
    return { file: cmd, args: [...args], ...(cwd ? { cwd } : {}) };
  }

  exec(cmd: string, args: string[], o: ExecOptions = {}): Promise<string> {
    return this.run(cmd, args, o);
  }

  async findClaude(): Promise<string | null> {
    const dirs = [
      ...(process.env.PATH ?? '').split(delimiter),
      posix.join(this.home, '.local/bin'),
      posix.join(this.home, '.claude/local'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
    ];
    for (const d of dirs) {
      if (!d) continue;
      const p = posix.join(d, 'claude');
      if (existsSync(p)) return p;
    }
    return null;
  }

  toHostPath(p: string): string {
    return p;
  }

  fromHostPath(p: string): string | null {
    return p.startsWith('/') ? p : null;
  }

  readonly where = 'this machine';

  realpath(p: string): string | null {
    return realOrNull(p);
  }

  secretStoreName(): string {
    return this.kind === 'darwin' ? 'the macOS Keychain' : 'the system keyring (KWallet or GNOME Keyring)';
  }
}
