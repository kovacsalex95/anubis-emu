import { create } from 'zustand';
import type { LiveFolder } from '../../shared/api';
import { useAnubis } from './store';

/**
 * The folder each shell is in now, as its pane header shows it (decisions.md "New shells open in the live folder").
 * Page-only and never saved: it is a display value, and main stays the owner of a window's `cwd` (the accepted
 * folder, which main stores and new shells open in). A shell in `/` shows `/` while new shells still open in its
 * accepted folder.
 */
export const useLiveFolders = create<{ byWin: Record<string, string> }>(() => ({ byWin: {} }));

/** The folder a pane shows: the live one once read, else the stored one. */
export function useShownFolder(winId: string, stored: string): string {
  return useLiveFolders((s) => s.byWin[winId]) ?? stored;
}

/** Reads the windows' folders from main in one call; the pane headers and the stored folders follow. */
export async function readLiveFolders(winIds: readonly string[]): Promise<Record<string, LiveFolder>> {
  if (winIds.length === 0) return {};
  let res: Record<string, LiveFolder>;
  try {
    res = await window.anubis.windows.liveFolders([...winIds]);
  } catch {
    return {}; // a window closed meanwhile; the next tick reads the rest
  }
  const entries = Object.entries(res);
  useLiveFolders.setState((s) => {
    const changed = entries.filter(([id, f]) => s.byWin[id] !== (f.live ?? f.accepted));
    if (changed.length === 0) return s;
    const byWin = { ...s.byWin };
    for (const [id, f] of changed) byWin[id] = f.live ?? f.accepted;
    return { byWin };
  });
  // Main stored the accepted folders; the page's copy follows (it is what a split or a restart uses).
  if (entries.some(([id, f]) => useAnubis.getState().windows.find((w) => w.id === id && w.cwd !== f.accepted))) {
    useAnubis.setState((s) => ({ windows: s.windows.map((w) => (res[w.id] && w.cwd !== res[w.id]!.accepted ? { ...w, cwd: res[w.id]!.accepted } : w)) }));
  }
  return res;
}
