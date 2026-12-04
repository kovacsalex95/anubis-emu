import { z } from 'zod';

/**
 * Paths in the shell's world: what the shell and `claude` see. They are POSIX on every platform (on Windows the shell
 * runs in WSL), so they are handled with POSIX rules everywhere; only main's Host adapter turns them into paths the
 * app itself can open.
 */
export const posixAbsPath = (max = 1024) => z.string().startsWith('/').max(max);

/** The last part of a POSIX path (`/a/b/c.md` → `c.md`). */
export function posixBasename(p: string): string {
  const trimmed = p.length > 1 ? p.replace(/\/+$/, '') : p;
  return trimmed.slice(trimmed.lastIndexOf('/') + 1) || trimmed;
}

/** `/home/u/dev/x` → `~/dev/x` when `home` is `/home/u`. */
export function shortenHome(p: string, home: string): string {
  if (home.length > 1 && (p === home || p.startsWith(`${home}/`))) return `~${p.slice(home.length)}`;
  return p;
}
