import { posix } from 'node:path';
import type { RepoInfo } from '../shared/api';
import { hfs } from './host/fs';

/**
 * The checked-out branch from `.git/HEAD` (a worktree's `.git` file points at its git dir). No git process runs.
 * null when HEAD is detached or unreadable.
 */
export function readBranch(repo: string): string | null {
  try {
    let gitDir = posix.join(repo, '.git');
    const st = hfs.stat(gitDir);
    if (st?.isFile()) {
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(hfs.readText(gitDir));
      if (!m) return null;
      gitDir = posix.isAbsolute(m[1]!) ? m[1]! : posix.join(repo, m[1]!);
    }
    const head = /^ref:\s*refs\/heads\/(.+?)\s*$/.exec(hfs.readText(posix.join(gitDir, 'HEAD')));
    return head ? head[1]!.slice(0, 200) : null;
  } catch {
    return null;
  }
}

/** Directories directly under devRoot that hold `.git` (shell paths), with their branch. */
export function listRepos(devRoot: string): RepoInfo[] {
  try {
    return hfs
      .entries(devRoot)
      .filter((d) => d.isDirectory() && !d.name.startsWith('.') && hfs.exists(posix.join(devRoot, d.name, '.git')))
      .map((d) => posix.join(devRoot, d.name))
      .sort((a, b) => a.localeCompare(b))
      .map((path) => ({ path, branch: readBranch(path) }));
  } catch {
    return [];
  }
}
