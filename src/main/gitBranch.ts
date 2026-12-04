import { parseBranch, parseShortHash } from '../shared/autoName';
import type { Host } from './host';

const OPTS = { timeoutMs: 3000, maxBuffer: 64 * 1024 };

/**
 * The git branch checked out at `dir` (a shell path), for a shell's automatic name: the branch, a short hash for a
 * detached HEAD, or null outside a git work tree. Runs `git` where the shells run, with no shell and a timeout.
 */
export async function gitBranch(host: Pick<Host, 'exec'>, dir: string): Promise<string | null> {
  let out: string;
  try {
    out = await host.exec('git', ['-C', dir, 'branch', '--show-current'], OPTS);
  } catch {
    return null; // not a work tree, no git, or too slow
  }
  const branch = parseBranch(out);
  if (branch) return branch;
  try {
    return parseShortHash(await host.exec('git', ['-C', dir, 'rev-parse', '--short', 'HEAD'], OPTS));
  } catch {
    return null;
  }
}
