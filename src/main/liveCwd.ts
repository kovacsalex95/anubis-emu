import { isWithin } from './fsutil';

export type FolderChecks = {
  /** The work folders (settings). */
  roots: readonly string[];
  home: string;
  /** Resolves symlinks; null when the path does not exist. */
  real: (p: string) => string | null;
  isDir: (p: string) => boolean;
};

/**
 * A shell's live folder, as a place to open another shell: kept only when it is a folder that exists, under a work
 * folder or the home folder (symlinks followed). Anything else is null, and the caller uses the window's stored
 * folder instead (decisions.md "New shells open in the live folder").
 */
export function acceptLiveCwd(live: string | null, c: FolderChecks): string | null {
  if (!live || !live.startsWith('/') || live.length > 4096) return null;
  const real = c.real(live);
  if (!real || !c.isDir(real)) return null;
  const allowed = [...c.roots, c.home].map((r) => c.real(r)).filter((r): r is string => !!r);
  return allowed.some((r) => isWithin(real, r, { allowEqual: true })) ? live : null;
}
