import { readdirSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';

/**
 * The OS process tree. `pgid`/`tpgid`: the process group and the terminal's foreground process group (-1 when there
 * is none); a shell sits at its prompt when the terminal's foreground group is its own.
 */
export type ProcStat = { pid: number; comm: string; ppid: number; pgid?: number; tpgid?: number };
export type ProcTable = Map<number, ProcStat>;

/** Where the status engine gets the process tree from: one implementation per platform (Host). */
export interface ProcessSource {
  /** The processes `roots` and all their descendants (roots that no longer exist are left out). */
  snapshot(roots: number[]): Promise<ProcTable>;
}

/** Parses `/proc/<pid>/stat`. comm is in parentheses and may itself contain spaces or ')': split at the last ')'. */
export function parseStat(pid: number, raw: string): ProcStat | null {
  const open = raw.indexOf('(');
  const close = raw.lastIndexOf(')');
  if (open < 0 || close < open) return null;
  // After comm: state ppid pgrp session tty_nr tpgid …
  const rest = raw.slice(close + 2).split(' ');
  const [ppid, pgid, tpgid] = [Number(rest[1]), Number(rest[2]), Number(rest[5])];
  if (!Number.isInteger(ppid)) return null;
  return { pid, comm: raw.slice(open + 1, close), ppid, pgid: Number.isInteger(pgid) ? pgid : -1, tpgid: Number.isInteger(tpgid) ? tpgid : -1 };
}

export function readStat(pid: number, procRoot = '/proc'): ProcStat | null {
  try {
    return parseStat(pid, readFileSync(`${procRoot}/${pid}/stat`, 'utf8'));
  } catch {
    return null;
  }
}

export function listPids(procRoot = '/proc'): number[] {
  try {
    return readdirSync(procRoot)
      .filter((d) => /^\d+$/.test(d))
      .map(Number);
  } catch {
    return [];
  }
}

/** One synchronous scan of the whole process table: pid → stat. */
export function processTable(procRoot = '/proc'): ProcTable {
  const table: ProcTable = new Map();
  for (const pid of listPids(procRoot)) {
    const st = readStat(pid, procRoot);
    if (st) table.set(pid, st);
  }
  return table;
}

export function childrenOf(pid: number, table: ProcTable): number[] {
  const out: number[] = [];
  for (const st of table.values()) if (st.ppid === pid) out.push(st.pid);
  return out;
}

/** True when `ancestor` is on `pid`'s parent chain (not counting `pid` itself). */
export function hasAncestor(pid: number, ancestor: number, table: ProcTable): boolean {
  let cur = table.get(pid)?.ppid;
  for (let i = 0; i < 64 && cur !== undefined && cur > 1; i++) {
    if (cur === ancestor) return true;
    cur = table.get(cur)?.ppid;
  }
  return false;
}

/** All descendants of `pid` named `comm`. */
export function descendantsNamed(pid: number, comm: string, table: ProcTable): number[] {
  const out: number[] = [];
  for (const st of table.values()) if (st.comm === comm && hasAncestor(st.pid, pid, table)) out.push(st.pid);
  return out;
}

/** Keeps `roots` and their descendants from a full table. */
export function subtree(table: ProcTable, roots: number[]): ProcTable {
  const out: ProcTable = new Map();
  const queue = roots.filter((r) => table.has(r));
  const kids = new Map<number, number[]>();
  for (const st of table.values()) kids.set(st.ppid, [...(kids.get(st.ppid) ?? []), st.pid]);
  while (queue.length) {
    const pid = queue.shift()!;
    if (out.has(pid)) continue;
    out.set(pid, table.get(pid)!);
    queue.push(...(kids.get(pid) ?? []));
  }
  return out;
}

/**
 * Linux: walks only the shells' subtrees through `/proc/<pid>/task/<tid>/children` (a few reads per tick instead of
 * one per process on the machine), asynchronously. Kernels without `CONFIG_PROC_CHILDREN` have no `children` file:
 * then one full scan per call.
 */
export class LinuxProcSource implements ProcessSource {
  private childrenFiles: boolean | null = null;

  constructor(private readonly procRoot = '/proc') {}

  private async stat(pid: number): Promise<ProcStat | null> {
    try {
      return parseStat(pid, await readFile(`${this.procRoot}/${pid}/stat`, 'utf8'));
    } catch {
      return null;
    }
  }

  /** The children of every thread of `pid`, or null when the kernel has no `children` files. */
  private async children(pid: number): Promise<number[] | null> {
    let tids: string[];
    try {
      tids = await readdir(`${this.procRoot}/${pid}/task`);
    } catch {
      return [];
    }
    const out: number[] = [];
    for (const tid of tids) {
      try {
        const raw = await readFile(`${this.procRoot}/${pid}/task/${tid}/children`, 'utf8');
        for (const p of raw.split(' ')) if (/^\d+$/.test(p)) out.push(Number(p));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT' && this.childrenFiles === null) {
          // The thread may have just ended; the file is missing for every thread only without the kernel option.
          const st = await this.stat(pid);
          if (st) return null;
        }
      }
    }
    return out;
  }

  async snapshot(roots: number[]): Promise<ProcTable> {
    if (roots.length === 0) return new Map();
    if (this.childrenFiles !== false) {
      const out: ProcTable = new Map();
      const queue = [...roots];
      while (queue.length) {
        const pid = queue.shift()!;
        if (out.has(pid)) continue;
        const st = await this.stat(pid);
        if (!st) continue;
        out.set(pid, st);
        const kids = await this.children(pid);
        if (kids === null) {
          this.childrenFiles = false;
          return this.fullScan(roots);
        }
        this.childrenFiles = true;
        queue.push(...kids);
      }
      return out;
    }
    return this.fullScan(roots);
  }

  private async fullScan(roots: number[]): Promise<ProcTable> {
    const table: ProcTable = new Map();
    let names: string[];
    try {
      names = await readdir(this.procRoot);
    } catch {
      return table;
    }
    for (const d of names) {
      if (!/^\d+$/.test(d)) continue;
      const st = await this.stat(Number(d));
      if (st) table.set(st.pid, st);
    }
    return subtree(table, roots);
  }
}

/**
 * Parses `ps -o pid=,ppid=,pgid=,tpgid=,comm=` output (macOS, and Linux inside WSL). `comm` may be a full path
 * (macOS) or contain spaces: everything after the fourth number is the command; its last path part is kept.
 */
export function parsePs(stdout: string): ProcTable {
  const table: ProcTable = new Map();
  for (const line of stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(-?\d+)\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    const comm = m[5]!.split('/').pop()!.replace(/^-/, '');
    table.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), tpgid: Number(m[4]), comm });
  }
  return table;
}

/** macOS: one `ps` per call, then the roots' subtrees. */
export class PsProcSource implements ProcessSource {
  constructor(private readonly run: (cmd: string, args: string[]) => Promise<string>) {}

  async snapshot(roots: number[]): Promise<ProcTable> {
    if (roots.length === 0) return new Map();
    try {
      return subtree(parsePs(await this.run('ps', ['-axo', 'pid=,ppid=,pgid=,tpgid=,comm='])), roots);
    } catch {
      return new Map();
    }
  }
}
