import { realpathSync } from 'node:fs';

/** The path with every symlink resolved, or null when it does not exist. */
export function realOrNull(p: string): string | null {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
}

/**
 * True when `child` is inside `root` (both resolved, POSIX). `allowEqual`: the root itself counts as inside
 * (a launch may start in the dev root; a prompt file can never be the projects folder itself).
 */
export function isWithin(child: string, root: string, opts: { allowEqual?: boolean } = {}): boolean {
  if (child === root) return !!opts.allowEqual;
  return child.startsWith(root.endsWith('/') ? root : `${root}/`);
}
