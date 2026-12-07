import { execFile, execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import * as nodePty from 'node-pty';
import type { IPty } from 'node-pty';
import { sanitizeEnv } from '../env';
import { parsePs, type ProcTable } from '../proc';
import { goodPid, parsePidCwds, parseReadlink, PID_CWDS_SCRIPT, xdgAppDirs, type AppDirs, type ExecOptions, type Host } from './types';

/** A WSL distro name as `wsl.exe -d` takes it. */
export const DISTRO_RE = /^[A-Za-z0-9._-]{1,64}$/;

/** Shell path → the path Windows opens: `/mnt/c/x` → `C:\x`; anything else → `\\wsl.localhost\<distro>\…`. */
export function wslToHostPath(p: string, distro: string): string {
  const drive = /^\/mnt\/([a-z])(?:\/(.*))?$/.exec(p);
  if (drive) return `${drive[1]!.toUpperCase()}:\\${(drive[2] ?? '').replaceAll('/', '\\')}`;
  return `\\\\wsl.localhost\\${distro}${p === '/' ? '\\' : p.replaceAll('/', '\\')}`;
}

/** A Windows path → the shell path, or null when this distro cannot see it (another distro, a network share). */
export function hostToWslPath(p: string, distro: string): string | null {
  const unc = /^\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)(\\.*)?$/i.exec(p);
  if (unc) {
    if (unc[1]!.toLowerCase() !== distro.toLowerCase()) return null;
    const rest = (unc[2] ?? '').replaceAll('\\', '/').replace(/\/+$/, '');
    return rest || '/';
  }
  const drive = /^([A-Za-z]):(?:[\\/](.*))?$/.exec(p);
  if (drive) {
    const rest = (drive[2] ?? '').replaceAll('\\', '/').replace(/\/+$/, '');
    return `/mnt/${drive[1]!.toLowerCase()}${rest ? `/${rest}` : ''}`;
  }
  return null;
}

/** The facts `init` reads inside the distro: its name, the user's home and login shell, and the XDG data and state folders. */
export const INFO_SCRIPT =
  'printf "%s\\n%s\\n%s\\n%s\\n%s\\n" "$WSL_DISTRO_NAME" "$HOME" "$(getent passwd "$(id -un)" | cut -d: -f7)" "$XDG_DATA_HOME" "$XDG_STATE_HOME"';

export type WslInfo = { distro: string; home: string; shell: string; xdgData?: string; xdgState?: string };

export function parseInfo(stdout: string): WslInfo | null {
  const [distro, home, shell, xdgData, xdgState] = stdout.replace(/\r/g, '').split('\n');
  if (!distro || !DISTRO_RE.test(distro) || !home?.startsWith('/')) return null;
  return {
    distro,
    home,
    shell: shell?.startsWith('/') ? shell : '/bin/bash',
    ...(xdgData?.startsWith('/') ? { xdgData } : {}),
    ...(xdgState?.startsWith('/') ? { xdgState } : {}),
  };
}

/**
 * One fixed script per status tick: the process table, then (after a marker) every process whose environment carries
 * a window's `ANUBIS_WIN` marker, NUL-separated. No user input goes into it.
 */
export const PS_SCRIPT = "ps -eo pid=,ppid=,pgid=,tpgid=,comm=; echo __ANUBIS_ENV__; grep -az '^ANUBIS_WIN=' /proc/[0-9]*/environ 2>/dev/null; true";

/** Splits PS_SCRIPT's output into the process table and each window's Linux shell pid. */
export function parseWslSnapshot(stdout: string): { table: ProcTable; shells: Map<string, number> } {
  const i = stdout.indexOf('__ANUBIS_ENV__');
  const table = parsePs(i < 0 ? stdout : stdout.slice(0, i));
  const marked = new Map<string, Set<number>>();
  if (i >= 0) {
    for (const item of stdout.slice(i).split('\0')) {
      const m = /\/proc\/(\d+)\/environ:ANUBIS_WIN=([a-z0-9][a-z0-9-]{0,39})$/.exec(item.trim());
      if (!m) continue;
      const set = marked.get(m[2]!) ?? new Set<number>();
      set.add(Number(m[1]));
      marked.set(m[2]!, set);
    }
  }
  // Every process in the window inherits the marker: the shell is the one whose parent does not carry it.
  const shells = new Map<string, number>();
  for (const [winId, pids] of marked) {
    for (const pid of pids) {
      const ppid = table.get(pid)?.ppid;
      if (ppid !== undefined && !pids.has(ppid)) {
        shells.set(winId, pid);
        break;
      }
    }
  }
  return { table, shells };
}

/** The environment `wsl.exe` gets: the window marker and the terminal variables go through to Linux (WSLENV). */
export function wslEnv(winId: string, env: NodeJS.ProcessEnv): Record<string, string> {
  const out = sanitizeEnv(env);
  out.ANUBIS_WIN = winId;
  const pass = ['ANUBIS_WIN/u', 'TERM/u', 'COLORTERM/u', 'TERM_PROGRAM/u'];
  out.WSLENV = [...(env.WSLENV ? env.WSLENV.split(':') : []), ...pass].filter(Boolean).join(':');
  return out;
}

type Run = (args: string[], o?: ExecOptions) => Promise<string>;

function runWsl(args: string[], o: ExecOptions = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'wsl.exe',
      args,
      { timeout: o.timeoutMs ?? 30_000, maxBuffer: o.maxBuffer ?? 8 * 1024 * 1024, windowsHide: true, env: sanitizeEnv(process.env) },
      (err, stdout) => (err ? reject(err) : resolve(String(stdout))),
    );
  });
}

/**
 * Windows (experimental): every window is a login shell in a WSL distro, and Claude Code runs there. The app reaches
 * the distro's files through `\\wsl.localhost\<distro>`, runs programs with `wsl.exe`, and reads the process tree
 * inside the distro. Change notifications do not cross into Windows, so launch files are polled.
 */
export class WslHost implements Host {
  readonly kind = 'wsl' as const;
  readonly supportsWatch = false;
  home = '/';
  distro = '';
  private shell = '/bin/bash';
  private xdg: { XDG_DATA_HOME?: string; XDG_STATE_HOME?: string } = {};
  private shells = new Map<string, number>();
  private table: ProcTable = new Map();
  private readonly realCache = new Map<string, { at: number; value: string | null }>();
  private readonly run: Run;

  readonly processes = { snapshot: async (_roots: number[]) => this.snapshot() };

  constructor(private readonly opts: { distro?: string; run?: Run } = {}) {
    this.run = opts.run ?? runWsl;
  }

  private base(): string[] {
    const d = this.distro || this.opts.distro;
    return d && DISTRO_RE.test(d) ? ['-d', d] : [];
  }

  async init(): Promise<void> {
    let out: string;
    try {
      out = await this.run([...this.base(), '-e', 'sh', '-c', INFO_SCRIPT], { timeoutMs: 20_000 });
    } catch {
      throw new Error('WSL is not available. Anubis on Windows runs its shells in WSL 2: install it (wsl --install) and a distro with Claude Code in it.');
    }
    const info = parseInfo(out);
    if (!info) throw new Error('WSL answered, but its distro, home or shell could not be read.');
    this.distro = info.distro;
    this.home = info.home;
    this.shell = info.shell;
    this.xdg = { ...(info.xdgData ? { XDG_DATA_HOME: info.xdgData } : {}), ...(info.xdgState ? { XDG_STATE_HOME: info.xdgState } : {}) };
  }

  /** Inside the distro, where Claude Code runs (and so where its hook writes). */
  appDirs(): AppDirs {
    return xdgAppDirs(this.home, this.xdg);
  }

  spawnShell(o: { winId: string; cwd: string; cols: number; rows: number }): { pty: IPty; shell: string } {
    const pty = nodePty.spawn('wsl.exe', [...this.base(), '--cd', o.cwd, '-e', this.shell, '-l'], {
      name: 'xterm-256color',
      cols: o.cols,
      rows: o.rows,
      cwd: homedir(),
      env: wslEnv(o.winId, process.env),
    });
    return { pty, shell: this.shell };
  }

  shellPid(winId: string): number | undefined {
    return this.shells.get(winId);
  }

  /** `readlink` inside the distro. The Linux pid comes from the status snapshot; a new window may need a fresh one. */
  async liveCwd(winId: string): Promise<string | null> {
    if (!this.shells.has(winId)) await this.snapshot();
    const pid = this.shells.get(winId);
    if (pid === undefined || !Number.isInteger(pid) || pid <= 0) return null;
    try {
      return parseReadlink(await this.exec('readlink', [`/proc/${pid}/cwd`], { timeoutMs: 5000, maxBuffer: 64 * 1024 }));
    } catch {
      return null;
    }
  }

  /** One `wsl.exe` for every shell: the Linux pids come from the status snapshot (a fresh one when a shell is new). */
  async liveCwds(shells: readonly { winId: string }[]): Promise<Map<string, string | null>> {
    const res = new Map<string, string | null>(shells.map((s) => [s.winId, null]));
    if (shells.some((s) => !this.shells.has(s.winId))) await this.snapshot();
    const pids = shells.map((s) => ({ winId: s.winId, pid: this.shells.get(s.winId) })).filter((s): s is { winId: string; pid: number } => goodPid(s.pid));
    if (pids.length === 0) return res;
    try {
      const out = parsePidCwds(await this.exec('sh', ['-c', PID_CWDS_SCRIPT, 'sh', ...pids.map((s) => String(s.pid))], { timeoutMs: 5000, maxBuffer: 256 * 1024 }));
      for (const s of pids) res.set(s.winId, out.get(s.pid) ?? null);
    } catch {
      // keep the nulls: the page shows the stored folder
    }
    return res;
  }

  async isShellIdle(winId: string): Promise<boolean> {
    await this.snapshot();
    const pid = this.shells.get(winId);
    if (pid === undefined) return false;
    return this.table.get(pid)?.tpgid === pid;
  }

  closeShell(pty: IPty): void {
    pty.kill();
  }

  /** Through the login shell, so PATH is the one the user's shells have; `exec` replaces the shell with the program. */
  commandLine(cmd: string, args: readonly string[], cwd?: string): { file: string; args: string[]; cwd?: string } {
    return { file: 'wsl.exe', args: [...this.base(), ...(cwd ? ['--cd', cwd] : []), '-e', this.shell, '-lc', 'exec "$0" "$@"', cmd, ...args] };
  }

  exec(cmd: string, args: string[], o: ExecOptions = {}): Promise<string> {
    return this.run(this.commandLine(cmd, args, o.cwd).args, o);
  }

  async findClaude(): Promise<string | null> {
    try {
      const p = (await this.exec('sh', ['-c', 'command -v claude'], { timeoutMs: 10_000 })).trim();
      return p.startsWith('/') ? p : null;
    } catch {
      return null;
    }
  }

  private async snapshot(): Promise<ProcTable> {
    try {
      const out = await this.exec('sh', ['-c', PS_SCRIPT], { timeoutMs: 10_000 });
      const res = parseWslSnapshot(out);
      this.table = res.table;
      this.shells = res.shells;
    } catch {
      // keep the last one
    }
    return this.table;
  }

  toHostPath(p: string): string {
    return wslToHostPath(p, this.distro);
  }

  fromHostPath(p: string): string | null {
    return hostToWslPath(p, this.distro);
  }

  get where(): string {
    return this.distro || 'WSL';
  }

  /** Windows cannot follow Linux symlinks: `realpath` runs in the distro (cached for a minute; used at validation time, not in polling loops). */
  realpath(p: string): string | null {
    if (!p.startsWith('/')) return null;
    const hit = this.realCache.get(p);
    if (hit && Date.now() - hit.at < 60_000) return hit.value;
    let value: string | null = null;
    try {
      const out = execFileSync('wsl.exe', [...this.base(), '-e', 'realpath', '-e', '--', p], { timeout: 5000, windowsHide: true, encoding: 'utf8' }).trim();
      value = out.startsWith('/') ? out : null;
    } catch {
      value = null;
    }
    this.realCache.set(p, { at: Date.now(), value });
    return value;
  }

  secretStoreName(): string {
    return 'Windows (DPAPI)';
  }
}
