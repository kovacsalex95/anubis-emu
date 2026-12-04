import { posix } from 'node:path';
import type { RepoGroup } from '../shared/api';
import { isWithin } from './fsutil';
import { hfs } from './host/fs';
import { readBranch } from './repos';

/** The work folders. Every check that a path is "under the user's work" goes through here (shell paths). */

/** The roots that exist, resolved (symlinks too), in their order, without duplicates. */
export function realRoots(roots: readonly string[]): string[] {
  const out: string[] = [];
  for (const r of roots) {
    const rr = hfs.real(r);
    if (rr && !out.includes(rr) && hfs.isDir(rr)) out.push(rr);
  }
  return out;
}

/** The (real) root a real path is under, or null. The deepest root wins when roots nest. */
export function rootOf(realPath: string, roots: readonly string[]): string | null {
  let best: string | null = null;
  for (const r of realRoots(roots)) if (isWithin(realPath, r, { allowEqual: true }) && (!best || r.length > best.length)) best = r;
  return best;
}

/** First run: propose `~/dev` when it exists and no work folder is set yet. */
export function suggestedRoot(home: string, roots: readonly string[]): string | null {
  if (roots.length > 0) return null;
  const dev = posix.join(home, 'dev');
  return hfs.isDir(dev) ? dev : null;
}

/** Directories directly under each root that hold `.git`, with their branch, grouped by root in the roots' order. */
export function listRepos(roots: readonly string[]): RepoGroup[] {
  return roots.map((root) => {
    try {
      const repos = hfs
        .entries(root)
        .filter((d) => d.isDirectory() && !d.name.startsWith('.') && hfs.exists(posix.join(root, d.name, '.git')))
        .map((d) => posix.join(root, d.name))
        .sort((a, b) => a.localeCompare(b))
        .map((path) => ({ path, branch: readBranch(path) }));
      return { root, repos };
    } catch {
      return { root, repos: [] };
    }
  });
}
