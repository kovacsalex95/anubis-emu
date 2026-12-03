import { readdirSync, readFileSync } from 'node:fs';

/** The OS process tree from /proc. */
export type ProcStat = { pid: number; comm: string; ppid: number };

export function readStat(pid: number, procRoot = '/proc'): ProcStat | null {
  try {
    const raw = readFileSync(`${procRoot}/${pid}/stat`, 'utf8');
    // comm is in parentheses and may itself contain spaces or ')': split at the last ')'.
    const open = raw.indexOf('(');
    const close = raw.lastIndexOf(')');
    if (open < 0 || close < open) return null;
    const rest = raw.slice(close + 2).split(' ');
    const ppid = Number(rest[1]);
    if (!Number.isInteger(ppid)) return null;
    return { pid, comm: raw.slice(open + 1, close), ppid };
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

/** One scan of the process table: pid → stat. */
export function processTable(procRoot = '/proc'): Map<number, ProcStat> {
  const table = new Map<number, ProcStat>();
  for (const pid of listPids(procRoot)) {
    const st = readStat(pid, procRoot);
    if (st) table.set(pid, st);
  }
  return table;
}

export function childrenOf(pid: number, table: Map<number, ProcStat>): number[] {
  const out: number[] = [];
  for (const st of table.values()) if (st.ppid === pid) out.push(st.pid);
  return out;
}

/** True when `ancestor` is on `pid`'s parent chain (not counting `pid` itself). */
export function hasAncestor(pid: number, ancestor: number, table: Map<number, ProcStat>): boolean {
  let cur = table.get(pid)?.ppid;
  for (let i = 0; i < 64 && cur !== undefined && cur > 1; i++) {
    if (cur === ancestor) return true;
    cur = table.get(cur)?.ppid;
  }
  return false;
}

/** All descendants of `pid` named `comm`. */
export function descendantsNamed(pid: number, comm: string, table: Map<number, ProcStat>): number[] {
  const out: number[] = [];
  for (const st of table.values()) if (st.comm === comm && hasAncestor(st.pid, pid, table)) out.push(st.pid);
  return out;
}
